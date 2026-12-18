import type { ToolExecutionError } from "@arden-hq/loop"
import { SkillNameSchema, SkillVersionSchema } from "@arden-hq/protocol/effect/skills"
import { skillVersionText } from "@arden-hq/protocol/skills"
import { countOf } from "@arden-hq/std/count"
import { sha256Hex } from "@arden-hq/std/hash"
import { Effect, Schema } from "effect"

import { STORE_REASON } from "../persistence/errors.js"
import type { SkillError } from "../skills/errors.js"
import { SKILL_GROUPS, isSkillGroup } from "../skills/groups.js"
import { SKILL_CREATE_TOOL_NAME, SKILL_TOOL_NAME, SKILL_UPDATE_TOOL_NAME } from "../skills/guard.js"
import { loadSkillInstructions } from "../skills/instructions.js"
import { SkillCatalog } from "../skills/service.js"
import { renderSkillBranch, searchSkills, skillGroupEntries } from "../skills/skill-index.js"
import { appliedReceipt } from "./call-receipt.js"
import { defineServerTool, type ServerTool } from "./define.js"
import { observedKey } from "./run-context.js"
import { toolFailure, toolRefusal } from "./tool-failure.js"
import {
  applyTool,
  approvalPresentation,
  optDesc,
  optInt,
  optStr,
  params,
  readToolMeta,
  runTool,
  strField,
  trimField,
  writeToolMeta
} from "./tool-kit.js"

const SKILLS_HREF = "arden:settings/skills"
const skillRef = (name: string, resource: string | undefined): string =>
  resource === undefined ? `skill:${name}` : `skill:${name}/${resource}`

const resourceField = (description: string) => optStr(description, 1, 512)

const CreateParametersSchema = Schema.Struct({
  name: SkillNameSchema.annotate({
    description: "Lowercase Skill name using letters, digits, and hyphens."
  }),
  description: trimField("Short explanation of what the Skill does and when to use it.", 1, 1_024),
  version: optDesc(
    SkillVersionSchema,
    "Semantic version in major.minor.patch form. Defaults to 1.0.0."
  ),
  body: trimField(
    "Reusable Markdown instructions after frontmatter. Start with a heading. Keep shared guidance here and route substantial conditional detail to references.",
    1,
    500_000
  ),
  files: optDesc(
    Schema.Array(
      Schema.Struct({
        path: strField("Relative path inside scripts, references, or assets.", 1, 512),
        content: strField(
          "Complete UTF-8 file content. Add a file only when it materially helps the Skill.",
          0,
          2 * 1024 * 1024
        ),
        executable: Schema.Boolean.annotate({
          description: "Whether this file is executable. May be true only for files under scripts."
        })
      })
    ).check(Schema.isMaxLength(128)),
    "Optional supporting scripts, focused references, or output assets."
  )
})

const FAILURE_PREVIEWS: Record<SkillError["reason"], string> = {
  not_found: "Skill not found",
  invalid: "Invalid Skill",
  storage: "Skills unavailable",
  unavailable: "Skill marketplace unavailable"
}

const NOT_FOUND_MESSAGE =
  "No Skill or Skill group has that name. Check the exact name in the Skills index. If the tool group has no listed Skill, call its tools directly."

const failure = (error: SkillError): ToolExecutionError =>
  toolFailure(
    error.reason === STORE_REASON.not_found
      ? { reason: error.reason, message: NOT_FOUND_MESSAGE }
      : error,
    FAILURE_PREVIEWS[error.reason]
  )

const skillWriteMeta = (display_name: string, approval_preview: string) =>
  writeToolMeta({
    effect: "arden_db",
    display_name,
    standing: "always",
    kind: "skill",
    approval_preview,
    source: "_skills",
    concurrency_group: "skills",
    destructive: false,
    default_approval: "ask",
    idempotent: false
  })

export const skillTools = Effect.gen(function* () {
  const skills = yield* SkillCatalog
  return [
    defineServerTool({
      name: SKILL_TOOL_NAME,
      summary: "Loads a Skill’s instructions or lists a Skill group.",
      discovery: "direct",
      description:
        "Load one Skill by its exact name, or pass group to list its Skills with descriptions. Load a built-in Skill before the first call to the tool group it names, whether you call those tools directly or inside code_mode; load a local Skill when its description matches the request. A tool group without a Skill needs none. Call this tool directly. Read a linked resource only when relevant; reload if instructions were lost through compaction.",
      parameters: params({
        name: optDesc(SkillNameSchema, "Exact built-in or local Skill name. Omit when browsing."),
        group: optDesc(
          Schema.Literals(SKILL_GROUPS),
          "Group to browse. Omit when loading a Skill."
        ),
        offset: optInt("Zero-based offset for browsing a group. Reuse next_offset.", 0),
        resource: resourceField(
          "Linked Markdown reference under references/. Omit to load SKILL.md. Read only relevant references. Not used with a group name."
        )
      }),
      metadata: readToolMeta({
        display: [{ fact: "row", value: "skill" }],
        code_mode: false,
        display_name: "Load Skill",
        kind: "skill",
        approval_preview: "Load this Skill.",
        source: "_skills",
        scopes: ["memory_capture"]
      }),
      execute: async (input, ctx) => {
        const { group, name, resource, offset } = input
        if (
          (group === undefined) === (name === undefined) ||
          (group !== undefined && resource !== undefined) ||
          (name !== undefined && offset !== undefined)
        )
          throw toolRefusal(
            "Provide name and optional resource, or group and optional offset.",
            "Invalid Skill request"
          )
        const browse = async (branch: (typeof SKILL_GROUPS)[number]) => {
          const indexed = await runTool(skills.index(), ctx.signal, failure)
          const page = renderSkillBranch(
            branch,
            indexed.filter((skill) => ctx.run.omittedSkills?.has(skill.name) !== true),
            offset ?? 0
          )
          return {
            result: `Listed ${countOf(page.names.length, "Skill")} in ${branch}.`,
            preview: branch,
            data: { group: { name: branch, skills: page.names }, next_offset: page.nextOffset },
            model_content: [{ type: "text" as const, text: page.text }]
          }
        }
        if (group !== undefined) return browse(group)
        if (name === undefined) throw toolRefusal("Provide a Skill name.", "Invalid Skill request")
        const prepared = await runTool(
          loadSkillInstructions({
            skills,
            name,
            ...(resource === undefined ? {} : { resource })
          }).pipe(
            Effect.catchTag("SkillError", (error) =>
              resource === undefined &&
              isSkillGroup(name) &&
              error.reason === STORE_REASON.not_found
                ? Effect.succeed(undefined)
                : Effect.fail(error)
            )
          ),
          ctx.signal,
          failure
        )
        if (prepared === undefined && isSkillGroup(name)) return browse(name)
        if (prepared === undefined) throw toolRefusal(NOT_FOUND_MESSAGE, "Skill not found")
        const { loaded: content, sha256, block } = prepared
        ctx.run.observations.observe(observedKey.skill(content.name, input.resource), sha256)
        return {
          result: `Loaded /${content.name}${input.resource === undefined ? "" : ` ${input.resource}`}.`,
          preview: content.name,
          data: {
            skill: {
              name: content.name,
              description: content.description,
              version: skillVersionText(content.version),
              builtin: content.builtin
            }
          },
          model_content: [block]
        }
      }
    }),

    defineServerTool({
      name: "skill_list",
      summary: "Browses and searches Skills.",
      discovery: { group: "skills" },
      description:
        "Browse enabled built-in and local Skills without loading them. With no group or query, returns the groups with counts and summaries. With group, lists that group's Skills; with query, ranks Skills across all groups by name, group and description. Page by offset.",
      parameters: params({
        group: optDesc(
          Schema.Literals(SKILL_GROUPS),
          "Skill group to list. Omit for the group index."
        ),
        query: optStr(
          "Words to match in a Skill name, group or description. Omit to browse by group.",
          0,
          200
        ),
        offset: optInt(
          "Zero-based offset; defaults to 0. Reuse next_offset with the same group and query.",
          0
        ),
        limit: optInt("Maximum results, 1-20; defaults to 20.", 1, 20)
      }),
      metadata: readToolMeta({
        display_name: "Find Skills",
        kind: "skill",
        source: "_skills",
        approval_preview: "Find available Skills.",
        scopes: ["memory_capture"]
      }),
      execute: async (input, ctx) => {
        const indexed = (await runTool(skills.index(), ctx.signal, failure)).filter(
          (skill) => ctx.run.omittedSkills?.has(skill.name) !== true
        )
        const query = input.query?.trim() ?? ""
        if (input.group === undefined && query === "") {
          const data = { groups: skillGroupEntries(indexed) }
          return {
            result: JSON.stringify(data),
            preview: countOf(data.groups.length, "Skill group"),
            data
          }
        }
        const group = input.group
        const matches = searchSkills(
          group === undefined ? indexed : indexed.filter((skill) => skill.group === group),
          query
        )
        const offset = input.offset ?? 0
        const page = matches.slice(offset, offset + (input.limit ?? 20))
        const next = offset + page.length
        const data = {
          skills: page,
          total: matches.length,
          next_offset: next < matches.length ? next : null
        }
        return { result: JSON.stringify(data), preview: countOf(page.length, "Skill"), data }
      }
    }),

    defineServerTool({
      name: SKILL_CREATE_TOOL_NAME,
      summary: "Creates a Skill.",
      discovery: { group: "skills" },
      description:
        "Create one reusable local Skill after the user reviews its full instructions. Built-in Skill names are reserved. Include only guidance that changes decisions; add supporting files only when useful. The Skill is available as /<name> from the next model step.",
      parameters: Schema.toStandardSchemaV1(CreateParametersSchema),
      metadata: skillWriteMeta("Create Skill", "Create this local Skill."),
      approvalPrompt: async (input) => {
        const files = input.files ?? []
        const bodyText =
          files.length === 0
            ? input.body
            : [
                "SKILL.md body",
                input.body,
                ...files.flatMap((file) => [
                  "",
                  `${file.path}${file.executable ? " (executable)" : ""}`,
                  file.content
                ])
              ].join("\n")
        return {
          presentation: approvalPresentation({
            title: "Create this Skill?",
            fields: [
              ["Name", input.name],
              ["Version", input.version ?? "1.0.0"],
              ["Description", input.description],
              ["Files", String(files.length)]
            ],
            body: { label: "Contents", text: bodyText }
          })
        }
      },
      execute: async (input, ctx, effects) => {
        const created = await applyTool(
          effects,
          skills.create({ ...input, version: input.version ?? "1.0.0", files: input.files ?? [] }),
          ctx.signal,
          failure
        )
        const version = skillVersionText(created.version)
        return {
          result: `Created /${created.name} v${version}. It is available on the next model step.`,
          preview: `Created /${created.name} v${version}`,
          data: {
            skill: {
              name: created.name,
              description: created.description,
              version,
              enabled: created.enabled,
              builtin: false
            }
          },
          host: appliedReceipt(ctx, {
            kind: "target",
            resourceRef: skillRef(created.name, undefined),
            domain: "resource",
            title: created.name,
            href: SKILLS_HREF
          })
        }
      }
    }),

    defineServerTool({
      name: SKILL_UPDATE_TOOL_NAME,
      summary: "Changes a Skill.",
      discovery: { group: "skills" },
      description:
        "Replace an existing local SKILL.md or linked Markdown reference after reading that file with skill in this Run; a file changed since that read is refused. Previews the full replacement. Other files and enabled state stay unchanged; built-ins are immutable.",
      parameters: params({
        name: SkillNameSchema.annotate({
          description: "Exact local Skill name previously read with skill."
        }),
        resource: resourceField(
          "Existing linked Markdown reference to replace. Omit to update SKILL.md."
        ),
        content: strField(
          "Complete replacement text. SKILL.md requires valid frontmatter with the same name; references contain Markdown only.",
          1,
          500_000
        )
      }),
      metadata: skillWriteMeta("Update Skill", "Update these Skill instructions."),
      approvalPrompt: async (input) => ({
        presentation: approvalPresentation({
          title: "Update this Skill?",
          fields: [["Name", input.name]],
          body: { label: input.resource ?? "Replacement SKILL.md", text: input.content }
        })
      }),
      execute: async (input, ctx, effects) => {
        const read = observedKey.skill(input.name, input.resource)
        const expected_sha256 = ctx.run.observations.observed(read)
        if (expected_sha256 === undefined)
          throw toolRefusal(
            `Read ${input.resource ?? `/${input.name}`} with skill in this Run before replacing it, then retry.`,
            "Read required"
          )
        const updated = await runTool(
          skills.update({ ...input, expected_sha256 }),
          ctx.signal,
          failure
        )
        const source_sha256 = sha256Hex(updated.content)
        ctx.run.observations.observe(read, source_sha256)
        const changed = source_sha256 !== expected_sha256
        if (changed) effects.applied()
        else effects.unchanged()
        return {
          result: changed
            ? `Updated /${updated.name}. Reload it before following its revised instructions.`
            : `/${updated.name} already had this content; nothing changed.`,
          preview: changed ? `Updated /${updated.name}` : `/${updated.name} unchanged`,
          data: { name: updated.name },
          ...(changed
            ? {
                host: appliedReceipt(ctx, {
                  kind: "versioned_resource",
                  resourceRef: skillRef(updated.name, input.resource),
                  beforeVersion: expected_sha256,
                  afterVersion: source_sha256,
                  domain: "resource",
                  title:
                    input.resource === undefined
                      ? updated.name
                      : `${updated.name}/${input.resource}`,
                  href: SKILLS_HREF
                })
              }
            : {})
        }
      }
    })
  ] satisfies ReadonlyArray<ServerTool>
})
