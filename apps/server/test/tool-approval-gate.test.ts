import { Schema } from "effect"
import { PauseRequested, createToolset, type Interaction as LoopInteraction } from "@arden-hq/loop"
import type { ChatApprovalMode, Interaction as ProtocolInteraction } from "@arden-hq/protocol/chat"
import { describe, expect, it } from "vitest"
import { defineGoogleTool } from "../src/tools/google-tool-grant.js"
import { makeApprovalGate } from "../src/tools/approval-gate.js"
import { cardGrantSubject } from "../src/tools/approval-decision.js"
import { defineServerTool } from "../src/tools/define.js"
import { OUTWARD } from "../src/execution/impact.js"
import { matchesTool } from "../src/execution/rules.js"
import { toolGrantData, toolGrantSubject } from "../src/persistence/permissions/tool-grant.js"
import { gatePolicy } from "./kit.js"
import { metadata, pathArgs, run, toolsetFor } from "./tool-approval-gate-kit.js"

type Agrees<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false
type Declared<T> = T extends object
  ? { [K in keyof T as string extends K ? never : K]: Declared<T[K]> }
  : T
const interactionsAgree: Agrees<Declared<LoopInteraction>, Declared<ProtocolInteraction>> = true

describe("tool approval gate", () => {
  it("agrees with the protocol's Interaction", () => {
    expect(interactionsAgree).toBe(true)
  })

  it("lets a Helper-allowed call run in safe mode with the card's data and records the reason", async () => {
    const { toolset, reviewed } = toolsetFor({
      mode: "safe",
      verdict: async () => ({
        verdict: "allow",
        reason: "The task needs this folder"
      })
    })
    await expect(
      toolset.execute({
        name: "workspace",
        args: { path: "/tmp/project" },
        toolCallId: "1"
      })
    ).resolves.toMatchObject({
      content: "used:/tmp/project:safe:/tmp/project",
      data: {
        approval: {
          by: "helper",
          decision: "approved",
          reason: "The task needs this folder"
        }
      }
    })
    expect(reviewed).toEqual(["workspace"])
  })

  it.each(["email_send", "email_reply", "email_forward"])(
    "uses Auto review for %s unless explicitly allowed",
    async (name) => {
      const send = defineServerTool({
        name,
        description: "Send",
        parameters: pathArgs,
        metadata: { ...metadata, default_approval: "ask" },
        impact: () => OUTWARD,
        execute: async () => "Sent"
      })
      let reviews = 0
      const make = (explicit: boolean) =>
        createToolset([send], {
          toJsonSchema: () => ({ type: "object" }),
          approvalGate: makeApprovalGate({
            review: async () => {
              reviews++
              return { verdict: "allow", reason: "Reviewed" }
            },
            policy: gatePolicy("safe", explicit ? { overrides: { [name]: "approve" } } : {})
          })
        })(run)
      const request = { name, toolCallId: "mail", args: {} }
      await expect(make(false).execute(request)).resolves.toMatchObject({ content: "Sent" })
      expect(reviews).toBe(1)
      await expect(make(true).execute(request)).resolves.toMatchObject({ content: "Sent" })
      expect(reviews).toBe(1)
    }
  )

  it.each(["never", "ask", "read_only", "revoked", "words"] as const)(
    "rechecks %s changes after Auto review",
    async (change) => {
      const policy = gatePolicy("safe")
      const create = defineServerTool({
        name: "calendar_create_event",
        description: "Create event",
        parameters: pathArgs,
        metadata: { ...metadata, default_approval: "ask" },
        impact: () => OUTWARD,
        execute: async () => {
          throw new Error("Stale review executed")
        }
      })
      let reviewed = false
      const changed = gatePolicy(change === "read_only" ? "read_only" : "safe", {
        ...(change === "never" || change === "ask"
          ? { overrides: { calendar_create_event: change === "never" ? "deny" : "ask" } }
          : {}),
        ...(change === "words" ? { words: ["Ask before sharing"] } : {})
      })
      const tools = createToolset([create], {
        toJsonSchema: () => ({ type: "object" }),
        approvalGate: makeApprovalGate({
          review: async () => {
            reviewed = true
            return { verdict: "allow", reason: "Reviewed" }
          },
          policy: {
            ...policy,
            live: async (ctx) => {
              if (!reviewed) return policy.live(ctx)
              const after = await changed.live(ctx)
              return change === "revoked" ? { ...after, state: "revoked" } : after
            }
          }
        })
      })(run)
      const answer = tools.execute({ name: "calendar_create_event", toolCallId: "race", args: {} })
      if (change === "ask" || change === "words")
        await expect(answer).rejects.toMatchObject({ reason: "approval" })
      else await expect(answer).rejects.toMatchObject({ retryable: false })
      expect(reviewed).toBe(true)
    }
  )

  it.each(["email_send", "email_reply"])(
    "checks Save draft separately from %s, including after approval",
    async (name) => {
      const offered: string[] = []
      const sent: string[] = []
      const mail = defineServerTool({
        name,
        description: "Mail",
        parameters: pathArgs,
        metadata: { ...metadata, default_approval: "ask" },
        approvalPrompt: () => ({
          preview: "Email",
          presentation: {
            title: "Send?",
            fields: [],
            editable: {
              kind: "mail_draft",
              fields: ["body"],
              arguments: { body: "Hi" },
              account: "me@example.org"
            }
          }
        }),
        execute: async () => {
          sent.push("send")
          return "Sent"
        },
        approvalDraft: async () => {
          sent.push("draft")
          return "Draft"
        }
      })
      const make = (blocked: string) =>
        createToolset([mail], {
          toJsonSchema: () => ({ type: "object" }),
          approvalGate: makeApprovalGate({
            review: async () => ({ verdict: "ask", why: { kind: "failed" } }),
            policy: gatePolicy("ask", { offered, overrides: { [blocked]: "deny" } })
          })
        })(run)
      const request = { name, toolCallId: "mail", args: {} }
      const save = {
        ...request,
        approval: { approved: true as const, feedback: null, alternative: "draft" as const }
      }
      await expect(make("email_draft").execute(request)).rejects.toMatchObject({
        reason: "approval",
        presentation: { editable: { kind: "arguments" } }
      })
      await expect(make("email_draft").execute(save)).rejects.toMatchObject({ retryable: false })
      await expect(make(name).execute(save)).resolves.toMatchObject({ content: "Draft" })
      expect({ sent, offered }).toEqual({ sent: ["draft"], offered: [] })
    }
  )

  it("defers enrichApprovalCard until a user card is emitted, skipping it on helper allow and unattended refusal", async () => {
    const runEnrichCase = async ({
      mode,
      verdict,
      unattended = false
    }: {
      readonly mode: ChatApprovalMode
      readonly verdict: () => Promise<
        | { readonly verdict: "allow"; readonly reason: string }
        | {
            readonly verdict: "ask"
            readonly why: { readonly kind: "judged"; readonly reason: string }
          }
      >
      readonly unattended?: boolean
    }) => {
      let promptCalls = 0
      let enrichCalls = 0
      let revisionClaimed = 0
      const tool = defineServerTool({
        name: "browser_card_probe",
        description: "Probe deferred card enrichment",
        parameters: pathArgs,
        impact: () => OUTWARD,
        metadata: { ...metadata, default_approval: "ask", refuse_unattended: true },
        approvalPrompt: async () => {
          promptCalls += 1
          revisionClaimed += 1
          return {
            preview: "Click Submit",
            presentation: { title: "Click Submit?", fields: [] },
            data: { expected_revision: revisionClaimed }
          }
        },
        enrichApprovalCard: async (_input, _ctx, prompt) => {
          enrichCalls += 1
          return {
            ...prompt,
            presentation: {
              title: "Click Submit?",
              fields: [["On the page", "Checkout total $10"]]
            }
          }
        },
        execute: async (_input, ctx) => `rev:${String(ctx.approval?.data?.["expected_revision"])}`
      })
      const toolset = createToolset([tool], {
        toJsonSchema: () => ({ type: "object" }),
        approvalGate: makeApprovalGate({
          review: async () => verdict(),
          policy: gatePolicy(mode)
        })
      })(unattended ? { ...run, authority: { ...run.authority, unattended: true } } : run)
      const outcome = await toolset
        .execute({ name: "browser_card_probe", args: {}, toolCallId: `probe-${mode}` })
        .then(
          (result) => ({ kind: "ok" as const, content: result.content }),
          (cause: unknown) =>
            cause instanceof PauseRequested
              ? { kind: "paused" as const, presentation: cause.presentation, data: cause.data }
              : { kind: "refused" as const }
        )
      return { outcome, promptCalls, enrichCalls, revisionClaimed }
    }

    const allowed = await runEnrichCase({
      mode: "safe",
      verdict: async () => ({ verdict: "allow", reason: "Safe click" })
    })
    expect(allowed).toEqual({
      outcome: { kind: "ok", content: "rev:1" },
      promptCalls: 1,
      enrichCalls: 0,
      revisionClaimed: 1
    })

    const asked = await runEnrichCase({
      mode: "safe",
      verdict: async () => ({ verdict: "ask", why: { kind: "judged", reason: "Needs check" } })
    })
    expect(asked).toMatchObject({
      outcome: {
        kind: "paused",
        presentation: {
          title: "Click Submit?",
          fields: [["On the page", "Checkout total $10"]],
          why: "Needs check"
        },
        data: { expected_revision: 1 }
      },
      promptCalls: 1,
      enrichCalls: 1,
      revisionClaimed: 1
    })

    const askMode = await runEnrichCase({
      mode: "ask",
      verdict: async () => ({ verdict: "allow", reason: "unused" })
    })
    expect(askMode.enrichCalls).toBe(1)
    expect(askMode.revisionClaimed).toBe(1)

    const unattendedRefused = await runEnrichCase({
      mode: "safe",
      unattended: true,
      verdict: async () => ({ verdict: "ask", why: { kind: "judged", reason: "Needs user" } })
    })
    expect(unattendedRefused).toEqual({
      outcome: { kind: "refused" },
      promptCalls: 1,
      enrichCalls: 0,
      revisionClaimed: 1
    })
  })

  it("pauses on an ask verdict or a failed review with the card's note, and never reviews outside safe mode", async () => {
    const asked = toolsetFor({
      mode: "safe",
      verdict: async () => ({
        verdict: "ask",
        why: { kind: "judged", reason: "Writes outside the project." }
      })
    })
    await expect(
      asked.toolset.execute({
        name: "workspace",
        args: { path: "/x" },
        toolCallId: "2"
      })
    ).rejects.toMatchObject({
      reason: "approval",
      detail: "Use /x?",
      presentation: { title: "Use /x?", why: "Writes outside the project." }
    })
    const failed = toolsetFor({
      mode: "safe",
      verdict: () => Promise.reject(new Error("provider down"))
    })
    const failedPause = failed.toolset.execute({
      name: "workspace",
      args: { path: "/x" },
      toolCallId: "3"
    })
    await expect(failedPause).rejects.toMatchObject({ reason: "approval" })
    await expect(failedPause).rejects.not.toHaveProperty("presentation.why")
    const ask = toolsetFor({
      mode: "ask",
      verdict: async () => ({ verdict: "allow", reason: "unused" })
    })
    const askPause = ask.toolset.execute({
      name: "workspace",
      args: { path: "/x" },
      toolCallId: "4"
    })
    await expect(askPause).rejects.toMatchObject({ reason: "approval" })
    await expect(askPause).rejects.not.toHaveProperty("presentation.why")
    expect([asked.reviewed, failed.reviewed, ask.reviewed]).toEqual([
      ["workspace"],
      ["workspace"],
      []
    ])
  })

  it("never shows a user-only card to the Helper, in Auto or any mode", async () => {
    const auto = toolsetFor({
      mode: "safe",
      userOnly: true,
      verdict: async () => ({ verdict: "allow", reason: "unused" })
    })
    await expect(
      auto.toolset.execute({
        name: "workspace",
        args: { path: "/x" },
        toolCallId: "u1"
      })
    ).rejects.toMatchObject({ reason: "approval" })
    expect(auto.reviewed).toEqual([])
  })

  it("never stalls an unattended run: in every mode its card waits in the run's chat", async () => {
    const allowed = toolsetFor({
      mode: "safe",
      unattended: true,
      verdict: async () => ({ verdict: "allow", reason: "Routine" })
    })
    await expect(
      allowed.toolset.execute({
        name: "workspace",
        args: { path: "/x" },
        toolCallId: "r1"
      })
    ).resolves.toMatchObject({ data: { approval: { by: "helper" } } })
    expect(allowed.deferred).toEqual([])
    for (const options of [
      { mode: "safe", unattended: true },
      { mode: "safe", unattended: true, userOnly: true },
      { mode: "ask", unattended: true }
    ] as const) {
      const kept = toolsetFor(options)
      const outcome = await Promise.resolve(
        kept.toolset.execute({
          name: "workspace",
          args: { path: "/x" },
          toolCallId: "r2"
        })
      ).then(
        () => "ran",
        (cause: unknown) => {
          if (cause instanceof PauseRequested) return "paused"
          const message = String(Reflect.get(cause as object, "message"))
          return /card waits for them in this run's chat/.test(message) ? "waits" : "refused"
        }
      )
      expect({ outcome, deferred: kept.deferred }).toEqual({
        outcome: "waits",
        deferred: ["workspace"]
      })
    }
  })

  it("refuses an unattended call that cannot wait, and keeps no card to replay", async () => {
    for (const options of [
      { mode: "safe", unattended: true, live: true },
      { mode: "ask", unattended: true, live: true },
      { mode: "ask", unattended: true, live: true, decision: "ask" }
    ] as const) {
      const refused = toolsetFor(options)
      const outcome = await Promise.resolve(
        refused.toolset.execute({
          name: "workspace",
          args: { path: "/x" },
          toolCallId: "r3"
        })
      ).then(
        () => "ran",
        (cause: unknown) => (cause instanceof PauseRequested ? "paused" : "failed")
      )
      expect({ outcome, deferred: refused.deferred }).toEqual({
        outcome: "failed",
        deferred: []
      })
    }
  })

  it("lets Auto clear a call-specific requirement only for approval_bypass tools", async () => {
    const bypass = toolsetFor({ mode: "allow", bypass: true })
    await expect(
      bypass.toolset.execute({
        name: "workspace",
        args: { path: "/outside" },
        toolCallId: "6"
      })
    ).resolves.toMatchObject({
      content: "used:/outside:allow",
      data: { approval: { by: "mode", decision: "approved", mode: "allow" } }
    })
    const plain = toolsetFor({ mode: "allow" })
    await expect(
      plain.toolset.execute({
        name: "workspace",
        args: { path: "/outside" },
        toolCallId: "7"
      })
    ).rejects.toMatchObject({ reason: "approval" })
  })

  it("offers to stop asking only after a call the person approved", async () => {
    const approved = toolsetFor({ mode: "ask" })
    await approved.toolset.execute({
      name: "workspace",
      args: { path: "/outside" },
      toolCallId: "a",
      approval: {
        approved: true,
        feedback: null,
        data: { sandbox_root: "/outside" }
      }
    })
    expect(approved.offered).toEqual(["workspace"])

    const reviewed = toolsetFor({
      mode: "safe",
      verdict: async () => ({
        verdict: "allow",
        reason: "The task needs this folder"
      })
    })
    await reviewed.toolset.execute({
      name: "workspace",
      args: { path: "/outside" },
      toolCallId: "b"
    })
    const never = toolsetFor({ mode: "allow", bypass: true })
    await never.toolset.execute({
      name: "workspace",
      args: { path: "/outside" },
      toolCallId: "c"
    })
    expect([...reviewed.offered, ...never.offered]).toEqual([])
  })

  it("asks for a call whose Google grant is missing, in every mode, never reviewing it", async () => {
    const reviewed: string[] = []
    const toolFor = (mode: ChatApprovalMode, grantMissing: boolean) =>
      createToolset(
        [
          defineGoogleTool({
            google: {
              accounts: () => [
                {
                  id: "acct-1",
                  email: "me@example.com",
                  authorizations: [
                    {
                      service: "gmail",
                      status: "ready",
                      scopes: grantMissing ? [] : ["https://www.googleapis.com/auth/gmail.modify"]
                    }
                  ]
                }
              ],
              request: () => {
                throw new Error("a grant gate makes no request")
              }
            },
            grant: {
              grant: "gmail_modify",
              what: "change mail",
              note: "Allow mail changes",
              target: () => ({ accountRef: "me@example.com" })
            },
            name: "mailbox",
            description: "Change mail",
            parameters: pathArgs,
            metadata,
            execute: async () => "changed"
          })
        ],
        {
          toJsonSchema: () => ({ type: "object" }),
          approvalGate: makeApprovalGate({
            review: async (input) => {
              reviewed.push(input.name)
              return { verdict: "allow", reason: "unused" }
            },
            policy: gatePolicy(mode)
          })
        }
      )(run)
    for (const mode of ["ask", "safe", "allow"] as const) {
      await expect(
        toolFor(mode, true).execute({
          name: "mailbox",
          args: {},
          toolCallId: `g-${mode}`
        })
      ).rejects.toMatchObject({ reason: "approval" })
    }
    expect(reviewed).toEqual([])
    await expect(
      toolFor("allow", false).execute({
        name: "mailbox",
        args: {},
        toolCallId: "held"
      })
    ).resolves.toMatchObject({ content: "changed" })
  })

  it("records the user's approval and a saved rule, and says nothing for a call that never asks", async () => {
    const { toolset } = toolsetFor({ mode: "ask" })
    await expect(
      toolset.execute({
        name: "workspace",
        args: { path: "/outside" },
        toolCallId: "8",
        approval: {
          approved: true,
          feedback: null,
          grantStanding: true,
          data: { sandbox_root: "/outside" }
        }
      })
    ).resolves.toMatchObject({
      content: "used:/outside:ask:/outside",
      data: {
        approval: { by: "user", decision: "approved", saved_rule: true }
      }
    })
    const quiet = createToolset(
      [
        defineServerTool({
          name: "quiet",
          description: "Read something",
          parameters: pathArgs,
          metadata: { ...metadata, action: "read", changes_state: false },
          execute: async () => "read"
        })
      ],
      {
        toJsonSchema: () => ({ type: "object" }),
        approvalGate: makeApprovalGate({
          review: async () => ({ verdict: "ask", why: { kind: "failed" } }),
          policy: gatePolicy("allow")
        })
      }
    )(run)
    const result = await quiet.execute({
      name: "quiet",
      args: {},
      toolCallId: "9"
    })
    expect(result.data).toBeNull()
  })

  it("shares site rules across browser_act and browser_steps and offers site trust only after low-risk helper allows", async () => {
    const rule = { kind: "site" as const, tool: "browser_act", origin: "https://x.com" }
    expect(matchesTool({ tool: "browser_act", server: null, site: "https://x.com" })(rule)).toBe(
      true
    )
    expect(matchesTool({ tool: "browser_steps", server: null, site: "https://x.com" })(rule)).toBe(
      true
    )
    expect(matchesTool({ tool: "browser_upload", server: null, site: "https://x.com" })(rule)).toBe(
      false
    )
    expect(matchesTool({ tool: "browser_open", server: null, site: "https://x.com" })(rule)).toBe(
      false
    )
    const openRule = { kind: "site" as const, tool: "browser_open", origin: "https://x.com" }
    expect(
      matchesTool({ tool: "browser_open", server: null, site: "https://x.com" })(openRule)
    ).toBe(true)
    expect(
      matchesTool({ tool: "browser_act", server: null, site: "https://x.com" })(openRule)
    ).toBe(false)

    const offered: Array<{ readonly name: string; readonly site: string | undefined }> = []
    const browserSiteTool = defineServerTool({
      name: "browser_steps",
      description: "Run browser steps.",
      parameters: Schema.toStandardSchemaV1(Schema.Struct({ origin: Schema.String })),
      site: (input) => input.origin,
      metadata: { ...metadata, default_approval: "ask" },
      execute: async () => "ran"
    })
    const make = (lowRisk: boolean) =>
      createToolset([browserSiteTool], {
        toJsonSchema: () => ({ type: "object" }),
        approvalGate: makeApprovalGate({
          review: async () => ({
            verdict: "allow",
            reason: "Routine.",
            ...(lowRisk ? { lowRisk: true } : {})
          }),
          policy: {
            ...gatePolicy("safe"),
            offer: async ({ name, site }) => {
              offered.push({ name, site })
            }
          }
        })
      })(run)

    await make(false).execute({
      name: "browser_steps",
      args: { origin: "https://x.com" },
      toolCallId: "site-med"
    })
    expect(offered).toEqual([])

    await make(true).execute({
      name: "browser_steps",
      args: { origin: "https://x.com" },
      toolCallId: "site-low"
    })
    expect(offered).toEqual([{ name: "browser_steps", site: "https://x.com" }])
  })

  it("resolves browser_steps site grants, keeps locked actions asking under site allow, and ignores offer failures", async () => {
    const stepsTool = defineServerTool({
      name: "browser_steps",
      description: "Run browser steps.",
      parameters: Schema.toStandardSchemaV1(Schema.Struct({ origin: Schema.String })),
      site: (input) => input.origin,
      metadata: { ...metadata, default_approval: "ask" },
      execute: async () => "ran"
    })
    const cardSubject = cardGrantSubject({
      reason: "default",
      definition: stepsTool.definition,
      site: "https://x.com"
    })
    expect(cardSubject).toEqual({ kind: "site", tool: "browser_act", origin: "https://x.com" })
    expect(
      cardSubject === undefined
        ? undefined
        : toolGrantSubject("browser_steps", toolGrantData(cardSubject))
    ).toEqual({ kind: "site", tool: "browser_act", origin: "https://x.com" })
    expect(
      cardSubject === undefined
        ? undefined
        : toolGrantSubject("browser_upload", toolGrantData(cardSubject))
    ).toBeUndefined()

    const failingOfferToolset = createToolset([stepsTool], {
      toJsonSchema: () => ({ type: "object" }),
      approvalGate: makeApprovalGate({
        review: async () => ({ verdict: "allow", reason: "Routine.", lowRisk: true }),
        policy: {
          ...gatePolicy("safe"),
          offer: async () => {
            throw new Error("sqlite busy")
          }
        }
      })
    })(run)
    await expect(
      failingOfferToolset.execute({
        name: "browser_steps",
        args: { origin: "https://x.com" },
        toolCallId: "offer-err"
      })
    ).resolves.toMatchObject({ content: "ran" })

    const lockedOffers: Array<string> = []
    const lockedTool = defineServerTool({
      name: "browser_act",
      description: "Fill secret.",
      parameters: Schema.toStandardSchemaV1(Schema.Struct({ origin: Schema.String })),
      impact: () => ({ kind: "locked", category: "passwords" }),
      site: (input) => input.origin,
      metadata: { ...metadata, default_approval: "ask" },
      execute: async () => "filled"
    })
    const siteAllowedPolicy = {
      ...gatePolicy("safe"),
      live: async () => ({
        state: "active" as const,
        mode: "safe" as const,
        rules: {
          own: undefined,
          rules: [
            {
              id: "r1",
              list: { kind: "global" as const },
              subject: { kind: "site" as const, tool: "browser_act", origin: "https://x.com" },
              decision: "allow" as const,
              createdAt: "2026-12-06T00:00:00.000Z"
            }
          ]
        }
      }),
      offer: async ({ name }: { readonly name: string }) => {
        lockedOffers.push(name)
      }
    }
    const lockedToolset = createToolset([lockedTool], {
      toJsonSchema: () => ({ type: "object" }),
      approvalGate: makeApprovalGate({
        review: async () => ({ verdict: "allow", reason: "unused" }),
        policy: siteAllowedPolicy
      })
    })(run)
    await expect(
      lockedToolset.execute({
        name: "browser_act",
        args: { origin: "https://x.com" },
        toolCallId: "locked-ask"
      })
    ).rejects.toMatchObject({ reason: "approval" })

    await expect(
      lockedToolset.execute({
        name: "browser_act",
        args: { origin: "https://x.com" },
        toolCallId: "locked-approved",
        approval: { approved: true, feedback: null }
      })
    ).resolves.toMatchObject({ content: "filled" })
    expect(lockedOffers).toEqual([])
  })
})
