import {
  CAPABILITY_CANDIDATE,
  type CapabilityCandidate,
  type CapabilityProposal
} from "@arden-hq/protocol/chat"
import { McpServerNameSchema, MCP_CONNECTION_STATUS } from "@arden-hq/protocol/mcp"
import { SESSION_TYPE } from "@arden-hq/protocol/sessions"
import { slugify } from "@arden-hq/std/slug"
import { Effect, Schema } from "effect"

import { mcpPresetCatalog } from "../mcp/presets.js"
import { connectedServer } from "../mcp/public-server.js"
import { McpConnections } from "../mcp/service.js"
import {
  normalizeServerUrl,
  type ConnectedServer,
  type OfferCandidate
} from "../persistence/capability-offers/match.js"
import { CapabilityOfferStore } from "../persistence/capability-offers/store.js"
import { SessionQueries } from "../persistence/sessions/queries.js"
import { ToolExecutionStore } from "../persistence/tools/store.js"
import { ownerKeystrokes } from "../persistence/transcript/owner-words.js"
import { TranscriptQueries } from "../persistence/transcript/queries.js"
import { defineServerTool, type ServerTool } from "./define.js"
import { optDesc, optStr, params, readToolMeta, runEffect, strField } from "./tool-kit.js"

const isServerName = Schema.is(McpServerNameSchema)
const GENERIC_SERVER_LABELS = new Set(["www", "mcp", "api"])

const serverLabel = (suggested: string | undefined, url: string): string => {
  const cleaned = (suggested ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^[^a-z]+/, "")
    .replace(/-+$/, "")
    .slice(0, 32)
  if (isServerName(cleaned)) return cleaned
  const labels = new URL(url).hostname.split(".")
  const fromHost = slugify(
    labels.filter((l) => !GENERIC_SERVER_LABELS.has(l))[0] ?? labels[0] ?? ""
  )
  return isServerName(fromHost) ? fromHost : "server"
}

const SERVER_VERDICT = { accepted: "accepted", refused: "refused" } as const

export type ServerRequestVerdict =
  | {
      readonly kind: typeof SERVER_VERDICT.accepted
      readonly id: string
      readonly url: string
      readonly name: string
    }
  | {
      readonly kind: typeof SERVER_VERDICT.refused
      readonly reason: "child_agent" | "invalid_url" | "not_from_owner"
    }

export const vetServerRequest = (input: {
  readonly url: string
  readonly name?: string | undefined
  readonly ownerWords: ReadonlyArray<string>
  readonly childAgent: boolean
}): ServerRequestVerdict => {
  if (input.childAgent) return { kind: "refused", reason: "child_agent" }
  const wanted = normalizeServerUrl(input.url)
  if (wanted === undefined) return { kind: "refused", reason: "invalid_url" }
  for (const words of input.ownerWords) {
    for (const raw of words.match(/https?:\/\/[^\s<>"'`]+/gi) ?? []) {
      const spelled = raw.replace(/[.,;:!?)\]}>]+$/, "")
      if (normalizeServerUrl(spelled) === wanted) {
        return {
          kind: "accepted",
          id: wanted,
          url: spelled,
          name: serverLabel(input.name, spelled)
        }
      }
    }
  }
  return { kind: "refused", reason: "not_from_owner" }
}

const refusalText = (
  reason: Extract<ServerRequestVerdict, { readonly kind: "refused" }>["reason"]
): string => {
  switch (reason) {
    case "child_agent":
      return "Only the main conversation can offer a server. Ask your parent agent to do it."
    case "invalid_url":
      return "That address cannot be offered: it must be https (http only for localhost) and carry no password."
    case "not_from_owner":
      return "That URL did not come from the user's messages, so no server was offered. Ask the user to write the address in chat."
  }
}

const SEARCH_STOP_WORDS = new Set(["and", "for", "from", "need", "the", "with"])
const searchWords = (text: string): ReadonlySet<string> =>
  new Set(
    text
      .toLowerCase()
      .match(/[a-z0-9]+/g)
      ?.filter((word) => word.length >= 3 && !SEARCH_STOP_WORDS.has(word)) ?? []
  )

const readOwnerWords = async (
  transcript: TranscriptQueries["Service"],
  sessionId: string
): Promise<ReadonlyArray<string>> => {
  const words: string[] = []
  let cursor = -1
  for (let page = 0; page < 40; page += 1) {
    const rows = await runEffect(
      transcript.ownerMessagesAfter({ sessionId, sequence: cursor, limit: 250 })
    )
    for (const row of rows) words.push(ownerKeystrokes(row.envelope))
    const last = rows.at(-1)
    if (rows.length < 250 || last === undefined || last.sequence <= cursor) break
    cursor = last.sequence
  }
  return words
}

const matchingPresets = (
  need: string,
  catalog: ReturnType<typeof mcpPresetCatalog>
): ReturnType<typeof mcpPresetCatalog> => {
  const needWords = searchWords(need)
  return catalog
    .map((preset, index) => {
      const nameWords = searchWords(`${preset.id} ${preset.title}`)
      const descriptionWords = searchWords(preset.description)
      let score = 0
      let named = false
      for (const word of needWords) {
        if (nameWords.has(word)) {
          score += 4
          named = true
        }
        if (descriptionWords.has(word)) score += 1
      }
      return { preset, score, index, named }
    })
    .filter(({ named }) => named)
    .sort((left, right) => right.score - left.score || left.index - right.index)
    .map(({ preset }) => preset)
}

const spent = (
  results: ReadonlyArray<{
    readonly runId: string
    readonly data: Readonly<Record<string, unknown>>
  }>,
  runId: string
): { readonly cardsThisRun: number; readonly proposedIds: ReadonlySet<string> } => {
  const proposedIds = new Set<string>()
  let cardsThisRun = 0
  for (const result of results) {
    const candidates = result.data["candidates"]
    if (!Array.isArray(candidates) || candidates.length === 0) continue
    if (result.runId === runId) cardsThisRun += 1
    for (const candidate of candidates) {
      const id = (candidate as { readonly id?: unknown }).id
      if (typeof id === "string") proposedIds.add(id)
    }
  }
  return { cardsThisRun, proposedIds }
}

const BUILT_IN_SERVICE = /\b(gmail|google|calendar)\b/i

const offerCandidates = (
  candidates: ReadonlyArray<CapabilityCandidate>
): ReadonlyArray<OfferCandidate> =>
  candidates.map((candidate): OfferCandidate =>
    candidate.kind === CAPABILITY_CANDIDATE.mcpPreset
      ? { kind: "preset", id: candidate.id, title: candidate.title }
      : { kind: "url", url: candidate.url, title: candidate.title }
  )

export const capabilityTools = Effect.gen(function* () {
  const sessions = yield* SessionQueries
  const transcript = yield* TranscriptQueries
  const mcp = yield* McpConnections
  const executions = yield* ToolExecutionStore
  const offers = yield* CapabilityOfferStore
  const connectedServers = async (): Promise<ReadonlyArray<ConnectedServer>> =>
    (await runEffect(mcp.snapshot()))
      .filter((server) => server.status === MCP_CONNECTION_STATUS.connected)
      .map(connectedServer)

  return [
    defineServerTool({
      name: "capability_propose",
      summary: "Suggests a new ability Arden could add.",
      discovery: { group: "arden_settings" },
      description:
        "Offer the user a connection that would unblock what they asked for, shown as a card in chat. Call this only when you cannot proceed without one — never to list options. Describe the need; the server picks up to 3 presets whose name matches a word in it, and may return none. It also offers a server the user gave you by URL (server), only if they wrote that URL in chat; other agents cannot offer a server. One card per run; a preset or server already offered in this chat is not offered again. A need naming Gmail, Google or Calendar is refused: Google is a built-in connection. This installs nothing: the user decides.",
      parameters: params({
        need: strField(
          "What you cannot currently do, in your own words. Not a product name — the server matches this against its presets and picks the ids.",
          8,
          300
        ),
        server: optDesc(
          Schema.Struct({
            url: strField("The address exactly as the user wrote it in chat.", 8, 2000),
            name: optStr("A short lowercase label for the connection. Optional.", 0, 64),
            auth: optDesc(
              Schema.Literals(["oauth", "none", "headers"]),
              "How the user said it signs in. Defaults to oauth."
            )
          }),
          "A server the user gave you by URL."
        )
      }),
      metadata: readToolMeta({
        display_name: "Propose Capability",
        approval_preview: "Suggest an integration that would unblock this request.",
        source: "_system",
        presentation: "conversation"
      }),
      execute: async (input, ctx) => {
        const { need, server } = input
        const reply = (
          result: string,
          preview: string,
          candidates: Array<CapabilityCandidate> = []
        ) => ({
          result,
          preview,
          data: { need, candidates } satisfies CapabilityProposal
        })
        const keepOffer = async (candidates: ReadonlyArray<CapabilityCandidate>) => {
          try {
            await runEffect(
              offers.record({
                sessionId: ctx.run.sessionId,
                runId: ctx.run.runId,
                toolCallId: ctx.toolCallId,
                candidates: offerCandidates(candidates),
                connected: await connectedServers()
              })
            )
          } catch (cause) {
            Effect.runSync(Effect.logWarning("Could not keep the connection offer", { cause }))
          }
        }
        if (server === undefined && BUILT_IN_SERVICE.test(need)) {
          return reply(
            "Gmail, Google Calendar and Google Drive are Arden's built-in Google connection, not a catalog entry. Call the Gmail, Calendar or Drive tool you need: if the account is disconnected, its own reconnect prompt appears for the user. Do not offer another integration.",
            "Built-in Google connection"
          )
        }
        const history = await runEffect(
          executions
            .priorResults({ sessionId: ctx.run.sessionId, toolName: "capability_propose" })
            .pipe(Effect.catch(() => Effect.succeed([])))
        )
        const { cardsThisRun, proposedIds } = spent(history, ctx.run.runId)
        if (cardsThisRun >= 1) {
          return reply(
            "A capability was already proposed in this run. Continue without another.",
            "Already proposed"
          )
        }
        if (server !== undefined) {
          const header = await runEffect(sessions.loadHistoryHeader(ctx.run.sessionId))
          const verdict = vetServerRequest({
            url: server.url,
            name: server.name,
            ownerWords: await readOwnerWords(transcript, ctx.run.sessionId),
            childAgent: header?.sessionType === SESSION_TYPE.agent
          })
          if (verdict.kind === SERVER_VERDICT.refused) {
            return reply(refusalText(verdict.reason), "Server not offered")
          }
          if (proposedIds.has(verdict.id)) {
            return reply(
              "This server was already offered in this chat. Continue without offering it again.",
              "Already offered"
            )
          }
          const custom: CapabilityCandidate = {
            kind: "mcp_custom",
            id: verdict.id,
            title: verdict.name,
            url: verdict.url,
            auth: server.auth ?? "oauth"
          }
          await keepOffer([custom])
          return reply(
            `Offered ${custom.title} at the address the user gave. The connect choice is visible in chat. Wait for the user. Do not open Settings and do not act as if it is connected.`,
            custom.title,
            [custom]
          )
        }
        const presets = matchingPresets(need, mcpPresetCatalog())
        const seen = new Set(proposedIds)
        const candidates: Array<CapabilityCandidate> = []
        for (const preset of presets) {
          if (seen.has(preset.id)) continue
          seen.add(preset.id)
          candidates.push({
            kind: "mcp_preset",
            id: preset.id,
            title: preset.title,
            description: preset.description,
            setup_url: preset.setupUrl ?? null
          })
          if (candidates.length === 3) break
        }
        if (candidates.length === 0) {
          return reply(
            presets.length === 0
              ? "No preset covers that. Say plainly that you cannot do it."
              : "Every preset that covers that was already offered in this chat. Continue without offering it again.",
            "No capability fits"
          )
        }
        await keepOffer(candidates)
        const names = candidates.map((candidate) => candidate.title).join(", ")
        return reply(
          `Offered ${candidates.length === 1 ? "one option" : `${candidates.length} options`}: ${names}. The connection choice is visible in chat. Wait for the user. Do not open Settings and do not act as if it is connected.`,
          names,
          candidates
        )
      }
    })
  ] satisfies ReadonlyArray<ServerTool>
})
