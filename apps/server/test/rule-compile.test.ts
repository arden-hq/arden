import { homedir } from "node:os"
import { Effect } from "effect"
import { expect, it } from "vitest"
import type { StructuredCompletion } from "../src/models/structured-completion.js"
import { PermissionRulesError } from "../src/persistence/permissions/rules.js"
import { checkCompiled, compileWords } from "../src/tools/rule-compile.js"
import { partialService } from "./kit.js"

it("drops a compiled rule Settings would refuse, and names it", async () => {
  const subjects = (subject: {
    readonly kind: string
    readonly tool?: string
    readonly path?: string
    readonly access?: string
  }) => {
    if (subject.kind === "path") return Effect.succeed([subject])
    if (subject.tool === "made_up")
      return Effect.fail(
        new PermissionRulesError({
          operation: "save",
          reason: "invalid",
          message: "Unknown tool: made_up"
        })
      )
    return Effect.succeed([{ kind: "tool" as const, tool: subject.tool ?? "", server: null }])
  }
  const { kept, dropped } = await Effect.runPromise(
    checkCompiled(
      [
        { decision: "allow", wire: { kind: "tool", tool: "email_send" } },
        { decision: "allow", wire: { kind: "tool", tool: "made_up" } },
        { decision: "ask", wire: { kind: "path", path: "/Users/me/src", access: "change" } },
        { decision: "never", wire: "a folder rule named no folder" },
        { decision: "never", wire: { kind: "path", path: "/", access: "read" } },
        { decision: "never", wire: { kind: "path", path: homedir(), access: "read" } }
      ],
      subjects as never
    )
  )
  expect(kept.map((rule) => rule.wire)).toEqual([{ kind: "tool", tool: "email_send" }])
  expect(dropped).toHaveLength(5)
})

it("passes an explicit decision into the compiler and holds the result to it", async () => {
  const seenUsers: string[] = []
  const structured = partialService<StructuredCompletion["Service"]>("StructuredCompletion", {
    run: (input) => {
      seenUsers.push(input.user)
      return Effect.succeed({
        decision: "ask",
        scope: "unconditional",
        rules: [
          {
            kind: "tool",
            decision: "ask",
            tool: "email_send",
            server: null,
            command: null,
            path: null,
            access: null
          }
        ]
      })
    }
  })
  const subjects = (subject: { readonly kind: string; readonly tool?: string }) =>
    Effect.succeed([{ kind: "tool" as const, tool: subject.tool ?? "", server: null }])

  const explicit = await Effect.runPromise(
    compileWords({
      text: "sending replies",
      decision: "allow",
      role: "helper",
      sessionId: "s1",
      structured,
      tools: [{ name: "email_send", title: "Send email" }],
      connectors: [],
      subjects
    })
  )
  expect(seenUsers[0]).toBe("Decision: allow\nAction: sending replies")
  expect(explicit).toEqual({
    decision: "allow",
    rules: [
      {
        decision: "allow",
        wire: { kind: "tool", tool: "email_send" },
        subject: { kind: "tool", tool: "email_send", server: null }
      }
    ],
    dropped: []
  })

  const inferred = await Effect.runPromise(
    compileWords({
      text: "ask before sending an email",
      role: "helper",
      sessionId: null,
      structured,
      tools: [{ name: "email_send", title: "Send email" }],
      connectors: [],
      subjects
    })
  )
  expect(seenUsers[1]).toBe("ask before sending an email")
  expect(inferred.decision).toBe("ask")
  expect(inferred.rules.map(({ decision }) => decision)).toEqual(["ask"])
})

it.each([
  ["conditional", "allow", "allow", []],
  ["unclear", "never", "never", []],
  ["unconditional", "never", "allow", []],
  ["unconditional", "ask", "ask", ["email_send"]]
] as const)(
  "validates %s %s with suggested %s before preview",
  async (scope, decision, action, expected) => {
    const structured = partialService<StructuredCompletion["Service"]>("StructuredCompletion", {
      run: () =>
        Effect.succeed({
          decision,
          scope,
          rules: [
            {
              kind: "tool",
              decision: action,
              tool: "email_send",
              server: null,
              command: null,
              path: null,
              access: null
            }
          ]
        })
    })
    const result = await Effect.runPromise(
      compileWords({
        text: "Saving drafts",
        role: "helper",
        sessionId: null,
        structured,
        tools: [],
        connectors: [],
        subjects: (subject) =>
          Effect.succeed(subject.kind === "tool" ? [{ ...subject, server: null }] : [])
      })
    )
    expect(result.decision).toBe(decision)
    expect(result.rules.map(({ wire }) => (wire.kind === "tool" ? wire.tool : undefined))).toEqual(
      expected
    )
  }
)

it.each(["email_send", "email_reply", "email_forward", "session_send_message", "forward_message"])(
  "supports all general rule decisions for %s",
  async (tool) => {
    const subject = { kind: "tool" as const, tool }
    const { kept, dropped } = await Effect.runPromise(
      checkCompiled(
        [
          { decision: "allow", wire: subject },
          { decision: "ask", wire: subject },
          { decision: "never", wire: subject }
        ],
        () => Effect.succeed([{ ...subject, server: null }])
      )
    )
    expect(kept.map(({ decision }) => decision)).toEqual(["allow", "ask", "never"])
    expect(dropped).toEqual([])
  }
)
