import type { RunQuestion } from "@arden-hq/protocol/runs"
import {
  StoredRunQuestionContentSchema,
  wireRunQuestion,
  type StoredRunQuestion
} from "../persistence/runs/stored-question.js"
import { Schema } from "effect"
import { ApprovalModeSchema } from "@arden-hq/protocol/effect/permissions"
import type { OfferRequest } from "./permission-offer-facts.js"
import { wordsRuleText } from "../persistence/permissions/rules.js"

import { slugify } from "@arden-hq/std/slug"
import {
  enc,
  nonEmptyField,
  opt,
  optBool,
  optDesc,
  optInt,
  strField,
  trimField
} from "./tool-kit.js"

const WORDS_OFFER_MAX = 120

type QuestionContent = typeof StoredRunQuestionContentSchema.Type
const choiceFields = StoredRunQuestionContentSchema.fields.choices.value.fields

const FocusTargetSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("existing").annotate({
      description: "Open an existing ordinary Chat."
    }),
    session_ref: strField(
      "Exact reference of another active ordinary Chat in the current Space.",
      1,
      1024
    )
  }),
  Schema.Struct({
    kind: Schema.Literal("create").annotate({
      description: "Create one new ordinary Chat."
    }),
    name: trimField("Name for one new ordinary Chat in the current Space.", 1, 160),
    purpose: trimField("One sentence: what the thread is for.", 1, 400),
    starts_with: enc(
      Schema.Array(Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(300))).pipe(
        Schema.check(Schema.isMaxLength(6))
      ),
      "What is already decided, then the next step, one short line each. The new Chat starts from these."
    )
  })
]).annotate({
  description:
    "Offer to keep working here or open this target. Use it whenever the user asks for, suggests or asks your opinion on a separate chat, rather than only agreeing in prose; it is valid from the active Space conversation or an ordinary Chat in that Space. It brings its own answers, so leave choices out. It carries no permission grant."
})

const ChoiceInputSchema = Schema.Union([
  choiceFields.label,
  Schema.Struct({ label: choiceFields.label, detail: choiceFields.detail })
])

export const AskUserParametersSchema = Schema.Struct({
  prompt: StoredRunQuestionContentSchema.fields.prompt.annotate({
    description: "One specific question that needs the user's decision."
  }),
  detail: StoredRunQuestionContentSchema.fields.detail.annotate({
    description:
      "At most one short sentence of context the answer depends on, or the material itself behind an exact Markdown link on its own paragraph: [Open draft](returned-file-url), [Open form](verified-url), [Review changes](verified-url). The card shows two lines of it; do not restate the question or say what you have not done yet. Standalone links appear as contextual action buttons; label the actual action and reuse a verified destination, never guess one. Opening a link does not answer the question. Use null for a self-contained question."
  }),
  choices: optDesc(
    Schema.Array(ChoiceInputSchema).check(Schema.isMaxLength(6)),
    'Put your most probable, preferred answer first: the option you would choose by default. Up to six answer labels, e.g. ["Cancel it", "Keep it open"]. The user picks one, or several when multiple is true, and can always type their own answer instead or beside them; the card has its own close button (Skip, or Keep on hold on a Task question), so never offer one. Leave out for a free-text answer or when focus_target is set.'
  ),
  multiple: optBool(
    "true only when the user may pick more than one choice, e.g. which of these to keep. Leave out for one choice."
  ),
  timeout: optDesc(
    Schema.Struct({
      fallback: optDesc(
        trimField(
          "Exact label of the first choice: your explicit fallback if the user is away. Omit to continue remaining independent work without an answer while keeping the card open. Only use an action already authorized; never use silence as permission.",
          1,
          160
        ),
        "Optional exact label of the first choice. Omit to keep the card open and continue independent work when the timer elapses."
      ),
      seconds: optInt(
        "Seconds to wait. Defaults to 180 (3 minutes); choose longer when useful.",
        1,
        2147483
      )
    }),
    "Optional timer. Omit for a blocking decision in ordinary chats. Task questions default to a 180-second continue-without-answer timer; expiry never grants approval or permission."
  ),
  focus_target: opt(FocusTargetSchema)
}).check(
  Schema.makeFilter((input) => {
    const choices = (input.choices ?? []).length
    if (input.timeout !== undefined) {
      if (input.focus_target !== undefined)
        return "Timers require an ordinary question, never a focus decision"
      if (input.timeout.fallback !== undefined) {
        if (input.multiple === true)
          return "Choice fallback timers require a single-choice question"
        const first = input.choices?.[0]
        const label = typeof first === "string" ? first : first?.label
        if (label !== input.timeout.fallback)
          return "timeout.fallback must name the first choice exactly"
      }
    }
    if (input.focus_target !== undefined && choices > 0)
      return "Send focus_target without choices: it brings its own answers (Continue here, Continue in <chat>). To offer your own answers instead, send choices without focus_target"
    if (input.multiple === true && choices < 2)
      return "multiple needs at least two choices to pick from. Leave it out for one choice or a free-text answer"
    return undefined
  })
)

type AskUserInput = typeof AskUserParametersSchema.Type

export const PermissionOfferParametersSchema = Schema.Struct({
  permission: Schema.Union([
    Schema.Struct({
      tool: strField("Exact name of the tool the person spoke about.", 1, 256),
      decision: optDesc(
        Schema.Literals(["allow", "ask", "deny"]),
        "allow (default): use it without asking. ask: always ask before it. deny: turn it off."
      )
    }),
    Schema.Struct({
      connector: strField(
        'The MCP server whose tools may all run without asking, as their source names it ("you can call GitHub when you want"). Prefer it over one tool when the person names the service.',
        1,
        256
      )
    }),
    Schema.Struct({
      mode: ApprovalModeSchema.annotate({
        description:
          'The chat\'s approval mode: allow is Never ask ("all granted", "stop asking me"), safe is Auto, ask is Ask every time, read_only is Read only.'
      })
    }),
    Schema.Struct({
      command: strField(
        'A host command whose prefix may run without asking, as the person would type it ("git push", "runpodctl get pod"). Its card also offers Arden\'s own jobs, the list a built-in automation runs commands under.',
        1,
        512
      )
    }),
    Schema.Struct({
      path: strField(
        'A folder or file by its full path or from ~ ("~/Documents", "~/src/demo"). read: use its files (open, attach, upload); change: write them. allow: without asking; never: not at all ("never touch Documents" is read, never).',
        1,
        1000
      ),
      access: Schema.Literals(["read", "change"]),
      decision: Schema.Literals(["allow", "never"])
    }),
    Schema.Struct({
      rule: nonEmptyField("The ref of a rule from permissions_read, to change or remove."),
      decision: Schema.Literals(["allow", "ask", "never", "remove"])
    }),
    Schema.Struct({
      words: strField(
        'The general action the rule is about, as a short reusable phrase matching the breadth the person stated: "sending replies", "sending emails", "pushing to GitHub", "uploading my CV". Name the action category only — never narrow it to the current task, case, thread, project, vendor, recipient, branch, or amount unless the person explicitly named that limit. The decision goes in `decision`, never in the words: no "always", "never", "you can", "without asking". No caveats, no "this does not cover…". For what no tool, connector or command names; the Auto reviewer reads it, in Auto only.',
        1,
        WORDS_OFFER_MAX
      ),
      decision: Schema.Literals(["allow", "ask", "never"])
    })
  ]).annotate({
    description:
      "The change to offer, as exactly one kind: a connector, one tool's rule, a folder, the chat's approval mode, a command prefix, a change to or removal of a rule by its id, or a rule in their words."
  })
})

export const askUserQuestion = (
  input: AskUserInput
): {
  readonly content: QuestionContent
  readonly focusTarget: AskUserInput["focus_target"]
} => {
  const base = { prompt: input.prompt, detail: input.detail }
  if (input.focus_target !== undefined) {
    return {
      content: {
        ...base,
        choices: [
          { id: "continue_here", label: "Continue here" },
          { id: "open_target", label: "Open target" }
        ]
      },
      focusTarget: input.focus_target
    }
  }
  const taken = new Set<string>()
  const choices = (input.choices ?? []).map((written, index) => {
    const choice = typeof written === "string" ? { label: written } : written
    const slugged = slug(choice.label) || `choice_${index + 1}`
    const id = taken.has(slugged) ? `${slugged}_${index + 1}` : slugged
    taken.add(id)
    return { ...choice, id }
  })
  return {
    content: { ...base, choices, ...(input.multiple === true ? { multiple: true } : {}) },
    focusTarget: undefined
  }
}

const slug = (label: string): string =>
  slugify(label, { separator: "_", normalize: "nfkd", lowerFirst: true, max: 48 })

export const permissionRequest = (
  permission: (typeof PermissionOfferParametersSchema.Type)["permission"]
): OfferRequest => {
  if ("connector" in permission) return { kind: "connector", server: permission.connector }
  if ("mode" in permission) return { kind: "mode", mode: permission.mode }
  if ("command" in permission) return { kind: "command", command: permission.command }
  if ("path" in permission)
    return {
      kind: "path",
      path: permission.path,
      access: permission.access,
      decision: permission.decision
    }
  if ("rule" in permission)
    return { kind: "rule", ruleRef: permission.rule, decision: permission.decision }
  if ("words" in permission)
    return { kind: "words", text: wordsRuleText(permission.words), decision: permission.decision }
  return {
    kind: "tool",
    tool: permission.tool,
    decision: TOOL_DECISION[permission.decision ?? "allow"]
  }
}

const TOOL_DECISION = { allow: "approve", ask: "ask", deny: "deny" } as const

export const questionData = (question: StoredRunQuestion): { readonly question: RunQuestion } => ({
  question: wireRunQuestion(question)
})
