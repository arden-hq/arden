import { countOf } from "@arden-hq/std/count"
import { byteLength, clipLine } from "@arden-hq/std/text"
import { renderPromptSection } from "../prompts/format.js"
import { SKILL_GROUPS, SKILL_GROUP_SUMMARY, type SkillGroup } from "./groups.js"

export const MAX_SKILL_INDEX_BYTES = 4_096
const MAX_BRANCH_BYTES = 8_192
const BRANCH_DESCRIPTION_CHARS = 160

export interface IndexedSkill {
  readonly name: string
  readonly description: string
  readonly group: SkillGroup
  readonly builtin: boolean
}

export interface SkillGroupEntry {
  readonly group: SkillGroup
  readonly count: number
  readonly summary: string
}

const INDEX_GUIDANCE =
  "Skills are grouped by domain. Load a Skill with skill(name) or browse with skill(group)."

const BUILT_IN_GUIDANCE = [
  "Built-in Skills are part of the system; each carries the rules for one tool group. Load it before the first call to that group, whether you call the tools directly or inside code_mode. Tools without a Skill need none.",
  "Load a Skill only when its instructions are absent from context; reload after compaction. Read linked references with skill(name, resource) only when relevant."
].join("\n")

const LOCAL_GUIDANCE =
  "Local Skills are installed by the user. Load one only when its description clearly matches the request and adds something beyond the tool contracts."

const MENTION_GUIDANCE =
  "If a user message contains an exact /name of a Skill, load that Skill before answering, do what it is for and keep the user's message unchanged."

const SEARCH_GUIDANCE = "Search every Skill by name or description with skill_list."

interface IndexGroup {
  readonly group: SkillGroup
  readonly builtins: ReadonlyArray<string>
  readonly local: ReadonlyArray<string>
}

export const renderSkillIndex = ({
  skills,
  canSearch
}: {
  readonly skills: ReadonlyArray<IndexedSkill>
  readonly canSearch: boolean
}): string | undefined => {
  const groups = SKILL_GROUPS.flatMap((group): ReadonlyArray<IndexGroup> => {
    const members = skills.filter((skill) => skill.group === group)
    if (members.length === 0) return []
    return [
      {
        group,
        builtins: members.filter((skill) => skill.builtin).map((skill) => skill.name),
        local: members
          .filter((skill) => !skill.builtin)
          .map((skill) => skill.name)
          .sort()
      }
    ]
  })
  if (groups.length === 0) return undefined
  const guidance = [
    INDEX_GUIDANCE,
    groups.some((group) => group.builtins.length > 0) && BUILT_IN_GUIDANCE,
    groups.some((group) => group.local.length > 0) && LOCAL_GUIDANCE,
    MENTION_GUIDANCE
  ].filter((line) => typeof line === "string")
  const render = (shown: ReadonlyMap<SkillGroup, number>): string => {
    const folded = groups.some((group) => (shown.get(group.group) ?? 0) < group.local.length)
    return renderPromptSection(
      "Skills",
      [
        ...guidance,
        ...(folded && canSearch ? [SEARCH_GUIDANCE] : []),
        "",
        ...groups.map((group) => groupLine(group, shown.get(group.group) ?? 0))
      ].join("\n")
    )
  }
  const complete = render(new Map(groups.map((group) => [group.group, group.local.length])))
  if (byteLength(complete) <= MAX_SKILL_INDEX_BYTES) return complete
  const shown = new Map<SkillGroup, number>()
  const smallestFirst = [...groups].sort((left, right) => left.local.length - right.local.length)
  for (const group of smallestFirst) {
    for (let count = 1; count <= group.local.length; count += 1) {
      shown.set(group.group, count)
      if (byteLength(render(shown)) > MAX_SKILL_INDEX_BYTES) {
        shown.set(group.group, count - 1)
        break
      }
    }
  }
  return render(shown)
}

const groupLine = (group: IndexGroup, shownLocal: number): string => {
  const hidden = group.local.length - shownLocal
  const local = [...group.local.slice(0, shownLocal), ...(hidden > 0 ? [`+${hidden} more`] : [])]
  const names = [
    ...(group.builtins.length > 0 ? [`${group.builtins.join(", ")}.`] : []),
    ...(local.length > 0 ? [`Local: ${local.join(", ")}`] : [])
  ]
  const count = countOf(group.builtins.length + group.local.length, "Skill")
  return `- ${group.group} (${count}): ${SKILL_GROUP_SUMMARY[group.group]}. ${names.join(" ")}`
}

export const skillGroupEntries = (
  skills: ReadonlyArray<IndexedSkill>
): ReadonlyArray<SkillGroupEntry> =>
  SKILL_GROUPS.flatMap((group) => {
    const count = skills.filter((skill) => skill.group === group).length
    return count === 0 ? [] : [{ group, count, summary: SKILL_GROUP_SUMMARY[group] }]
  })

export const searchSkills = (
  skills: ReadonlyArray<IndexedSkill>,
  query: string
): ReadonlyArray<IndexedSkill> => {
  const phrase = query.trim().toLowerCase()
  const terms = phrase.split(/\s+/u).filter((term) => term.length > 0)
  if (terms.length === 0) return skills
  const scored = skills.flatMap((skill) => {
    const name = skill.name.toLowerCase()
    const description = skill.description.toLowerCase()
    const score =
      (name === phrase ? 100 : 0) +
      terms.reduce(
        (sum, term) =>
          sum +
          (name.includes(term) ? 4 : 0) +
          (skill.group.includes(term) ? 2 : 0) +
          (description.includes(term) ? 1 : 0),
        0
      )
    return score === 0 ? [] : [{ skill, score }]
  })
  return scored
    .sort(
      (left, right) => right.score - left.score || left.skill.name.localeCompare(right.skill.name)
    )
    .map((entry) => entry.skill)
}

export const renderSkillBranch = (
  group: SkillGroup,
  skills: ReadonlyArray<IndexedSkill>,
  offset: number
): {
  readonly text: string
  readonly names: ReadonlyArray<string>
  readonly nextOffset: number | null
} => {
  const members = skills.filter((skill) => skill.group === group)
  const heading = `Skills in ${group} (${countOf(members.length, "Skill")}): ${SKILL_GROUP_SUMMARY[group]}. Load one with skill(name).`
  const lines = [heading]
  const names: string[] = []
  let used = byteLength(heading)
  for (const [position, skill] of members.slice(offset).entries()) {
    const index = position + offset
    const line = `- ${skill.name}${skill.builtin ? " (built-in)" : ""}: ${clipLine(skill.description, BRANCH_DESCRIPTION_CHARS)}`
    const rest = members.length - index - 1
    const trailer = rest > 0 ? byteLength(moreLine(rest, index + 1)) + 1 : 0
    if (used + byteLength(line) + 1 + trailer > MAX_BRANCH_BYTES) {
      lines.push(moreLine(members.length - index, index))
      return { text: lines.join("\n"), names, nextOffset: index }
    }
    lines.push(line)
    names.push(skill.name)
    used += byteLength(line) + 1
  }
  if (members.length === 0) lines.push("This group has no enabled Skills.")
  return { text: lines.join("\n"), names, nextOffset: null }
}

const moreLine = (count: number, offset: number): string =>
  `+${count} more. Call skill with this group and offset ${offset} for the next page.`
