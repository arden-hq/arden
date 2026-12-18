import type { ChatApprovalMode } from "@arden-hq/protocol/chat"
import { TOUR_GROUP, TOUR_GROUP_VALUES } from "@arden-hq/protocol/tools"
import { ApprovalModeSchema } from "@arden-hq/protocol/effect/permissions"
import { GoogleDesktopClientFileSchema } from "@arden-hq/protocol/effect/google"
import {
  GOOGLE_CLIENT_BLOCK,
  GOOGLE_CLIENT_CONFIGURED,
  GOOGLE_CLIENT_SECRET,
  type GoogleOAuthClient
} from "@arden-hq/protocol/google"
import { makeSqliteThreadClient } from "@arden-hq/sqlite-thread"
import { countOf } from "@arden-hq/std/count"
import { PUBLIC_WEB_URL, publicWebUrl } from "@arden-hq/std/url"
import { Effect, Option, Schema } from "effect"
import { Reactivity } from "effect/unstable/reactivity"
import { homedir, tmpdir } from "node:os"
import { copyFile, mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises"
import { basename, isAbsolute, join } from "node:path"

import { readSpecialChat, SPECIAL_CHAT_KIND } from "../context/special-chat.js"
import { GoogleConnections } from "../google/service.js"
import { ApprovalPolicyStore } from "../persistence/permissions/approval-policy.js"
import { RunQueries } from "../persistence/runs/queries.js"
import { SessionQueries } from "../persistence/sessions/queries.js"
import { SessionStore } from "../persistence/sessions/store.js"
import { SILENT_COMPLETION_EXTRA } from "../persistence/transcript/delivered-messages.js"
import { currentMillis } from "../runtime/clock.js"
import { chatHref } from "../sessions/chat-href.js"
import { Wiki } from "../wiki/service.js"
import {
  digestAgentKnowledge,
  findAgentKnowledge,
  importAgentKnowledge,
  SKIP_WORDS
} from "./agent-knowledge.js"
import { appliedReceipt } from "./call-receipt.js"
import { defineServerTool, type ServerTool } from "./define.js"
import { toolFailure, toolFault, toolRefusal } from "./tool-failure.js"
import {
  applyTool,
  approvalCard,
  defaultBool,
  EMPTY_PARAMS,
  optNonEmpty,
  params,
  readToolMeta,
  runEffect,
  runTool,
  writeToolMeta
} from "./tool-kit.js"
import { wikiFailure } from "./wiki-access.js"
import { writeIdentity } from "./wiki-identity.js"
import { pagesReceipt } from "./wiki-records.js"

const sessionReceipt = (
  ctx: Parameters<typeof appliedReceipt>[0],
  publicRef: string,
  resourceRef: string,
  title: string
) =>
  appliedReceipt(ctx, {
    kind: "target",
    resourceRef,
    domain: "session",
    title,
    href: chatHref({ publicRef })
  })

export const APPROVAL_MODE_LABEL: Record<ChatApprovalMode, string> = {
  read_only: "Read only",
  ask: "Ask every time",
  safe: "Auto",
  allow: "Never ask"
}

interface OnboardingToolServices {
  readonly sessions: SessionQueries["Service"]
  readonly store: SessionStore["Service"]
  readonly policy: ApprovalPolicyStore["Service"]
  readonly wiki: Wiki["Service"]
  readonly runs: RunQueries["Service"]
  readonly google: GoogleConnections["Service"]
  readonly home?: string
}

export const ONBOARDING_ONLY_TOOLS: ReadonlySet<string> = new Set([
  "onboarding_finish",
  "approval_mode_set",
  "agent_knowledge_scan",
  "agent_knowledge_import",
  "agent_knowledge_digest",
  "browser_history_summary"
])

const requireOnboardingSession = async (
  sessions: SessionQueries["Service"],
  sessionId: string,
  signal: AbortSignal,
  refusalMessage: string
) => {
  const session = await runEffect(sessions.loadHeaderSnapshot(sessionId), signal)
  if (
    session === null ||
    readSpecialChat(session.metadata)?.kind !== SPECIAL_CHAT_KIND.onboarding
  ) {
    throw toolRefusal(refusalMessage, "Not available here")
  }
  return session
}

export const makeOnboardingFinishTool = ({
  sessions,
  store
}: Pick<OnboardingToolServices, "sessions" | "store">): ServerTool =>
  defineServerTool({
    name: "onboarding_finish",
    summary: "Ends Getting started in this chat.",
    discovery: { group: "onboarding" },
    description:
      "End Getting started in this chat, after the user answered the last step or said they are done. After this, the Getting started steps no longer apply here. Only the onboarding chat may call this.",
    parameters: EMPTY_PARAMS,
    metadata: writeToolMeta({
      effect: "run_record",
      display_name: "Finish Getting Started",
      approval_preview: "End Getting started in this chat.",
      source: "_app",
      destructive: false
    }),
    execute: async (_input, ctx, effects) => {
      const session = await requireOnboardingSession(
        sessions,
        ctx.run.sessionId,
        ctx.signal,
        "Getting started is not running in this chat."
      )
      const finished = await runTool(
        store.finishOnboarding(ctx.run.sessionId),
        ctx.signal,
        (error) =>
          toolFailure(
            { reason: error.reason, message: `Getting started did not end: ${error.message}` },
            "Not ended"
          )
      )
      if (!finished) {
        effects.unchanged()
        return { result: "Getting started already ended.", preview: "Already ended" }
      }
      effects.applied()
      return {
        result: "Getting started ended.",
        preview: "Getting started ended",
        data: { finished: true },
        host: sessionReceipt(
          ctx,
          session.header.publicRef,
          `onboarding:${session.header.sessionId}`,
          "Getting started ended"
        )
      }
    }
  })

const makeOnboardingTools = ({
  sessions,
  store,
  policy,
  wiki,
  runs,
  google,
  home = homedir()
}: OnboardingToolServices): ReadonlyArray<ServerTool> => [
  makeBrowserHistorySummaryTool({ home }),

  defineServerTool({
    name: "agent_knowledge_scan",
    summary: "Finds notes other assistants keep on your Mac.",
    discovery: { group: "onboarding" },
    description:
      "List what the user taught other coding assistants on this Mac. Instructions: Claude Code (~/.claude/CLAUDE.md, ~/.claude/rules/*.md) and Codex (~/.codex/AGENTS.md, ~/.codex/memories/*.md). Separately, Claude Code's project memories (~/.claude/projects/*/memory/): per-repo working notes, imported only when the user asks for them. Returns file paths and file counts, never contents.",
    parameters: EMPTY_PARAMS,
    metadata: readToolMeta({
      display_name: "Find Other Assistants' Notes",
      approval_preview: "List notes other assistants keep on this Mac (names only).",
      source: "_local",
      default_approval: "ask",
      always_ask: true,
      code_mode: false
    }),
    approvalPrompt: () =>
      approvalCard({
        title: "Check for Claude Code and Codex notes",
        preview: "List Claude Code and Codex note file names on this Mac (names only).",
        fields: [["Scope", "File names only under ~/.claude and ~/.codex"]]
      }),
    execute: async () => {
      const knowledge = await findAgentKnowledge(home)
      const projectFiles = knowledge.projectMemories.reduce((n, m) => n + m.files.length, 0)
      const found = knowledge.instructions.length > 0 || projectFiles > 0
      return {
        result: found
          ? [
              ...knowledge.instructions.map(
                (s) => `${s.label} instructions: ${s.files.map((f) => f.display).join(", ")}`
              ),
              ...(projectFiles === 0
                ? []
                : [
                    `Claude Code project memories (optional, not imported by default): ${countOf(projectFiles, "file")} across ${knowledge.projectMemories.map((m) => `${m.project} (${m.files.length})`).join(", ")}`
                  ])
            ].join("\n")
          : "No Claude Code or Codex notes were found.",
        preview: found
          ? [
              ...knowledge.instructions.map((s) => `${s.label} ${s.files.length}`),
              ...(projectFiles === 0 ? [] : [`${projectFiles} project notes`])
            ].join(", ")
          : "No notes found",
        data: {
          instructions: knowledge.instructions.map((s) => ({
            app: s.app,
            label: s.label,
            files: s.files.map((f) => ({ path: f.display, bytes: f.bytes }))
          })),
          project_memories: knowledge.projectMemories.map((m) => ({
            project: m.project,
            path: m.display,
            count: m.files.length
          }))
        }
      }
    }
  }),

  defineServerTool({
    name: "agent_knowledge_import",
    summary: "Copies other assistants’ notes into memory.",
    discovery: { group: "onboarding" },
    description:
      "Copy the user's Claude Code and Codex instructions (the files agent_knowledge_scan lists as instructions) into Memory as read-only reference pages under imported/claude-code/ and imported/codex/, in one change. Set include_project_memories only when the user asked for their per-repo project memories too. Call only after the user agreed in this chat. Importing again refreshes changed files and leaves unchanged ones; files that look like they hold secrets are skipped and reported.",
    parameters: params({
      include_project_memories: defaultBool(
        "Also copy Claude Code's per-repo project memories (~/.claude/projects/*/memory/). Only when the user asked for them. Defaults to false."
      )
    }),
    metadata: writeToolMeta({
      effect: "arden_db",
      display_name: "Import Other Assistants' Notes",
      approval_preview: "Copy Claude Code and Codex notes into Memory.",
      source: "_wiki",
      default_approval: "ask",
      always_ask: true,
      code_mode: false,
      concurrency_group: "wiki_write",
      destructive: false
    }),
    approvalPrompt: (input) =>
      approvalCard({
        title: "Import notes from other assistants",
        preview: input.include_project_memories
          ? "Copy Claude Code & Codex instructions and per-project notes into Memory."
          : "Copy Claude Code & Codex instructions into Memory (no project notes).",
        approve_label: "Import notes",
        fields: [
          [
            "Scope",
            input.include_project_memories
              ? "Instructions plus Claude Code per-project notes"
              : "Instructions only (per-project notes excluded)"
          ],
          ["Destination", "Read-only pages under imported/ in Memory"]
        ]
      }),
    execute: async (input, ctx, effects) => {
      const identity = await writeIdentity(runs, { ...ctx.run, signal: ctx.signal })
      const imported = await importAgentKnowledge({
        home,
        includeProjectMemories: input.include_project_memories,
        target: {
          write: ({ directories, pages }) =>
            applyTool(
              effects,
              wiki.importReferencePages({
                directories,
                pages,
                authority: identity.authority,
                commit: {
                  actor: identity.actor,
                  origin: identity.origin,
                  reason: `import ${countOf(pages.length, "note")} from other assistants`
                }
              }),
              ctx.signal,
              wikiFailure
            )
        }
      })
      const copied = imported.created.length + imported.updated.length
      if (copied === 0) effects.unchanged()
      const receipt = pagesReceipt(ctx, imported.committed)
      return {
        ...(receipt === undefined ? {} : { host: receipt }),
        result: [
          `Imported ${countOf(copied, "page")} (${imported.created.length} new, ${imported.updated.length} refreshed); ${imported.unchanged.length} already current.`,
          ...imported.skipped.map((skip) => `Skipped ${skip.path}: ${SKIP_WORDS[skip.reason]}.`),
          "Read what they say with agent_knowledge_digest. Link a page as [Page](arden:memory/<path>)."
        ].join("\n"),
        preview: `${copied} notes imported`,
        data: {
          created: imported.created,
          updated: imported.updated,
          unchanged: imported.unchanged,
          skipped: imported.skipped
        }
      }
    }
  }),

  defineServerTool({
    name: "agent_knowledge_digest",
    summary: "Reads other assistants’ notes.",
    discovery: { group: "onboarding" },
    description:
      "Read what the user taught Claude Code and Codex: the text of their instruction files, each under its file path, within about 12000 characters. Set include_project_memories to true only when the user explicitly agreed to include Claude Code's per-repo project notes. Files past the budget are named, not read. Use it to learn how the user works and what they are building; cite a fact by its file path. Files that look like they hold secrets are named, never read.",
    parameters: params({
      include_project_memories: defaultBool(
        "Also read Claude Code's per-repo project memory indexes (~/.claude/projects/*/memory/). Set to true only when the user explicitly asked to include project notes. Defaults to false."
      )
    }),
    metadata: readToolMeta({
      display_name: "Read Other Assistants' Notes",
      approval_preview: "Read the notes other assistants keep on this Mac.",
      source: "_local",
      default_approval: "ask",
      always_ask: true,
      code_mode: false
    }),
    approvalPrompt: (input) =>
      approvalCard({
        title: "Read notes from other assistants",
        preview: input.include_project_memories
          ? "Read Claude Code & Codex instructions and per-project note indexes."
          : "Read Claude Code & Codex instructions (no project notes).",
        fields: [
          [
            "Scope",
            input.include_project_memories
              ? "Instructions plus Claude Code per-project note indexes"
              : "Instructions only (per-project notes excluded)"
          ]
        ]
      }),
    execute: async (input) => {
      const digest = await digestAgentKnowledge({
        home,
        includeProjectMemories: input.include_project_memories
      })
      return { result: digest, preview: "Read their notes", data: { chars: digest.length } }
    }
  }),

  defineServerTool({
    name: "approval_mode_set",
    summary: "Sets how often Arden asks before acting.",
    discovery: { group: "onboarding" },
    description:
      "Set how much this chat, and every new chat, checks with the user before acting, after the user chose it in the Getting started chat. Only the onboarding chat may call this; everywhere else the user changes it from ⌘K or Settings → Permissions.",
    parameters: params({
      mode: ApprovalModeSchema.annotate({
        description:
          "The mode the user chose: read_only (Read only), ask (Ask every time), safe (Auto, the default) or allow (Never ask)."
      })
    }),
    metadata: writeToolMeta({
      effect: "arden_db",
      display_name: "Set Approval Mode",
      approval_preview: "Change how much this chat and new chats ask before acting.",
      source: "_app",
      destructive: false
    }),
    execute: async (input, ctx, effects) => {
      const session = await requireOnboardingSession(
        sessions,
        ctx.run.sessionId,
        ctx.signal,
        "Only the Getting started chat sets its approval mode. Tell the user to change it from ⌘K or Settings → Permissions."
      )
      await applyTool(
        effects,
        policy
          .setSession({ sessionId: ctx.run.sessionId, mode: input.mode })
          .pipe(Effect.andThen(policy.setDefaultMode(input.mode))),
        ctx.signal,
        (error) =>
          toolFailure(
            {
              reason: error.reason,
              message: `The approval mode was not changed: ${error.message}`
            },
            "Mode unchanged"
          )
      )
      return {
        result: `This chat now uses ${APPROVAL_MODE_LABEL[input.mode]}.`,
        preview: APPROVAL_MODE_LABEL[input.mode],
        data: { mode: input.mode },
        host: sessionReceipt(
          ctx,
          session.header.publicRef,
          `approval_mode:${session.header.sessionId}`,
          `Approval mode: ${APPROVAL_MODE_LABEL[input.mode]}`
        )
      }
    }
  }),

  makeOnboardingFinishTool({ sessions, store }),

  defineServerTool({
    name: "show_tour",
    summary: "Shows you around Arden.",
    discovery: { group: "onboarding" },
    description:
      "Start the app's guided spotlight walkthrough of Arden's sidebar, ⌘K, Space panel, composer, and Arden menu. Use it when the user asks to be shown around. Returns at once; the app runs the walkthrough.",
    parameters: params({
      group: Schema.Literals(TOUR_GROUP_VALUES)
        .annotate({
          description:
            "Which part to show: spaces (Spaces, New Space, Space panel), tasks (Space panel and active Tasks), composer (message box and ⌘K), menu (Arden menu for Automations, Memory, and Settings), or all. Defaults to all."
        })
        .pipe(Schema.withDecodingDefault(Effect.succeed(TOUR_GROUP.all)))
    }),
    metadata: readToolMeta({
      display: [{ fact: "app", value: "tour" }],
      display_name: "Show Me Around",
      approval_preview: "Show a short tour of the app.",
      source: "_app"
    }),
    execute: async (input) => ({
      result:
        "The tour started. End your turn with no text; the user comes back to this chat when it ends.",
      preview: "Tour started",
      data: { started: true, group: input.group },
      message_extras: { [SILENT_COMPLETION_EXTRA]: "show_tour" }
    })
  }),

  defineServerTool({
    name: "google_client_import",
    summary: "Sets up your Google sign-in.",
    discovery: { group: "onboarding" },
    description:
      "Import the user's own Google OAuth client (a Desktop app client JSON downloaded from Google Cloud) so Arden can connect Gmail, Calendar and Drive. Reads the newest client_secret_*.json in ~/Downloads unless a path is given; the file must be a Desktop app client of 64 KB or less. Refuses while Google accounts are connected with another client or a sign-in is in progress. The secret is stored in Arden's vault and never returned. Load the google-setup Skill before the first call.",
    parameters: params({
      path: optNonEmpty(
        "Absolute path of the downloaded client JSON. Omit to use the newest client_secret_*.json in ~/Downloads.",
        4_096
      )
    }),
    metadata: writeToolMeta({
      effect: "arden_db",
      display_name: "Import Google Client",
      approval_preview: "Import your Google OAuth client from Downloads.",
      source: "_app",
      destructive: false
    }),
    execute: async (input, ctx, effects) => {
      if (input.path !== undefined && !isAbsolute(input.path)) {
        throw toolRefusal(
          `${input.path} is not an absolute path. Retry with the full path of the client JSON, or omit path to use ~/Downloads.`,
          "Path not absolute"
        )
      }
      const file = input.path ?? (await newestClientFile(join(home, "Downloads")))
      if (file === undefined) {
        throw toolFault(
          "No client_secret_*.json was found in ~/Downloads. Download the Desktop client JSON from Google Cloud, then retry.",
          "Client file not found"
        )
      }
      const client = await readClientFile(file)
      const configured = await runTool(google.configureClient(client.oauth), ctx.signal, (error) =>
        toolFailure(error, "Google client not saved")
      )
      if (configured.status === GOOGLE_CLIENT_CONFIGURED.blocked) {
        effects.unchanged()
        return {
          result:
            configured.reason === GOOGLE_CLIENT_BLOCK.accountsConnected
              ? "Not imported: Google accounts are already connected with another client. Disconnect them in Settings first, or keep the current client."
              : "Not imported: a Google sign-in is in progress. Finish or cancel it, then retry.",
          preview: "Google client not changed",
          data: { status: "blocked", reason: configured.reason, file: basename(file) }
        }
      }
      effects.applied()
      return {
        host: appliedReceipt(ctx, {
          kind: "target",
          resourceRef: `google_client:${client.oauth.clientId}`,
          domain: "other",
          title: `Google client: ${client.projectId}`,
          href: "arden:settings/integrations"
        }),
        result: `Imported the Google client from ${basename(file)} (project ${client.projectId}). Connect each service next.`,
        preview: "Google client imported",
        data: { status: "configured", file: basename(file), project_id: client.projectId }
      }
    }
  })
]

export const onboardingTools = Effect.gen(function* () {
  return makeOnboardingTools({
    sessions: yield* SessionQueries,
    store: yield* SessionStore,
    policy: yield* ApprovalPolicyStore,
    wiki: yield* Wiki,
    runs: yield* RunQueries,
    google: yield* GoogleConnections
  })
})

const newestClientFile = async (downloads: string): Promise<string | undefined> => {
  const names = (await readdir(downloads).catch(() => [])).filter((name) =>
    /^client_secret_.*\.json$/.test(name)
  )
  const dated = await Promise.all(
    names.map(async (name) => {
      const info = await stat(join(downloads, name)).catch(() => undefined)
      return info?.isFile() === true ? [{ path: join(downloads, name), at: info.mtimeMs }] : []
    })
  )
  return dated.flat().sort((left, right) => right.at - left.at)[0]?.path
}

const readClientFile = async (
  file: string
): Promise<{ readonly oauth: GoogleOAuthClient; readonly projectId: string }> => {
  const info = await stat(file).catch(() => undefined)
  if (info?.isFile() !== true || info.size > 64 * 1024) {
    throw toolRefusal(`${basename(file)} is not a Google client file.`, "Not a client file")
  }
  const decoded = Schema.decodeUnknownOption(Schema.fromJsonString(GoogleDesktopClientFileSchema))(
    await readFile(file, "utf8")
  )
  if (Option.isNone(decoded)) {
    throw toolRefusal(
      `${basename(file)} is not a Desktop app OAuth client. In Google Cloud, create an OAuth client of type Desktop app and download its JSON.`,
      "Not a Desktop client"
    )
  }
  const { client_id, client_secret, project_id } = decoded.value.installed
  return {
    oauth: {
      clientId: client_id,
      secret: { kind: GOOGLE_CLIENT_SECRET.confidential, clientSecret: client_secret }
    },
    projectId: project_id
  }
}

const HISTORY_WINDOW_DAYS = 90
const HISTORY_MIN_VISITS = 10
const HISTORY_MIN_DAYS = 2
const HISTORY_MAX_DOMAINS = 40
const DAY_MS = 86_400_000
const CHROMIUM_EPOCH_OFFSET_MS = 11_644_473_600_000

const CHROMIUM_BROWSER_ROOTS: ReadonlyArray<string> = [
  "Google/Chrome",
  "Arc/User Data",
  "BraveSoftware/Brave-Browser",
  "Microsoft Edge",
  "Chromium",
  "net.imput.helium"
]
const SECOND_LEVEL = new Set(["co", "com", "net", "org", "gov", "ac", "edu"])
const SEARCH_HOSTS = new Set([
  "google.com",
  "bing.com",
  "duckduckgo.com",
  "search.yahoo.com",
  "yandex.ru",
  "yandex.com",
  "baidu.com",
  "search.brave.com",
  "kagi.com",
  "ecosia.org"
])
const SEARCH_SECTIONS = new Set(["", "search", "webhp", "url", "html"])

const webDomain = (raw: string): string | undefined => {
  const page = publicWebUrl(raw)
  if (page.kind === PUBLIC_WEB_URL.refused) return undefined
  const host = page.url.hostname.toLowerCase().replace(/^www\./, "")
  const labels = host.split(".")
  if (labels.length < 2 || labels.every((label) => /^\d+$/.test(label)) || host.includes(":"))
    return undefined
  const first = page.url.pathname.split("/")[1]?.toLowerCase() ?? ""
  if (SEARCH_HOSTS.has(host) && SEARCH_SECTIONS.has(first)) return undefined
  return labels
    .slice(SECOND_LEVEL.has(labels.at(-2) ?? "") && labels.length > 2 ? -3 : -2)
    .join(".")
}

const summarizeHistory = (
  visits: ReadonlyArray<{ readonly url: string; readonly at: number }>,
  since: number
) => {
  const domains = new Map<string, { visits: number; days: Set<number> }>()
  for (const visit of visits) {
    if (visit.at < since) continue
    const domain = webDomain(visit.url)
    if (domain === undefined) continue
    const entry = domains.get(domain) ?? { visits: 0, days: new Set() }
    entry.visits += 1
    entry.days.add(Math.floor(visit.at / DAY_MS))
    domains.set(domain, entry)
  }
  return [...domains]
    .filter(
      ([, entry]) => entry.visits >= HISTORY_MIN_VISITS && entry.days.size >= HISTORY_MIN_DAYS
    )
    .sort(([aDom, a], [bDom, b]) =>
      a.visits === b.visits ? aDom.localeCompare(bDom) : b.visits - a.visits
    )
    .slice(0, HISTORY_MAX_DOMAINS)
    .map(([domain, entry]) => ({
      domain,
      visits: entry.visits
    }))
}

const readProfileVisits = async (file: string, since: number) => {
  const directory = await mkdtemp(join(tmpdir(), "arden-history-"))
  try {
    const copy = join(directory, "History")
    await copyFile(file, copy)
    const rows = await runEffect(
      Effect.scoped(
        Effect.flatMap(
          makeSqliteThreadClient({ filename: copy, readonly: true, disableWAL: true }),
          (sql) =>
            sql.unsafe<Record<string, unknown>>(
              "SELECT u.url AS url, v.visit_time / 1000 AS visit_ms FROM visits v JOIN urls u ON u.id = v.url WHERE v.visit_time >= ?",
              [BigInt(Math.floor(since) + CHROMIUM_EPOCH_OFFSET_MS) * 1000n]
            )
        )
      ).pipe(Effect.provide(Reactivity.layer))
    )
    return rows.flatMap((row) =>
      typeof row["url"] === "string" && typeof row["visit_ms"] === "number"
        ? [{ url: row["url"], at: row["visit_ms"] - CHROMIUM_EPOCH_OFFSET_MS }]
        : []
    )
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

const makeBrowserHistorySummaryTool = ({
  home = homedir()
}: { readonly home?: string } = {}): ServerTool =>
  defineServerTool({
    name: "browser_history_summary",
    summary: "Reads a summary of your recent browsing.",
    discovery: { group: "onboarding" },
    description: `Summarize which websites the user visits most, from the History of Chromium-family browsers on this Mac (Chrome, Arc, Brave, Edge, Chromium, Helium). Returns up to ${HISTORY_MAX_DOMAINS} domain names visited at least ${HISTORY_MIN_VISITS} times on ${HISTORY_MIN_DAYS} or more days in the last ${HISTORY_WINDOW_DAYS} days with visit counts only; never page titles, paths, or full URLs. This is private browsing data: call it only after the user explicitly agreed to it in this chat, and say you are reading it first.`,
    parameters: EMPTY_PARAMS,
    metadata: readToolMeta({
      background: true,
      display_name: "Browser History Summary",
      approval_preview: "Read which sites you visit most (names and counts only).",
      source: "_local",
      default_approval: "ask",
      always_ask: true,
      code_mode: false
    }),
    approvalPrompt: () =>
      approvalCard({
        title: "Read top visited sites",
        preview: `Read top domain names and visit counts from the last ${HISTORY_WINDOW_DAYS} days.`,
        fields: [
          ["Window", `Last ${HISTORY_WINDOW_DAYS} days`],
          ["Includes", "Domain names and visit counts only (no URLs or page titles)"]
        ]
      }),
    execute: async () => {
      const since = currentMillis() - HISTORY_WINDOW_DAYS * DAY_MS
      const profiles = (
        await Promise.all(
          CHROMIUM_BROWSER_ROOTS.map(async (rel) => {
            const root = join(home, "Library", "Application Support", rel)
            const names = (await readdir(root).catch(() => [])).filter(
              (name) => name === "Default" || /^Profile \d+$/.test(name)
            )
            return (
              await Promise.all(
                names.map(async (profile) => {
                  const file = join(root, profile, "History")
                  return (await stat(file).catch(() => undefined))?.isFile() === true ? [file] : []
                })
              )
            ).flat()
          })
        )
      ).flat()
      const readable = (
        await Promise.all(
          profiles.map((file) =>
            readProfileVisits(file, since).then(
              (visits) => [visits],
              () => []
            )
          )
        )
      ).flat()
      if (profiles.length > 0 && readable.length === 0)
        throw toolRefusal(
          "Browser history was found but could not be read. Continue without it and ask the user what they do instead.",
          "History unreadable"
        )
      const domains = summarizeHistory(readable.flat(), since)
      return {
        result:
          domains.length === 0
            ? "No browser history with regularly visited sites was found. Ask the user what they do instead."
            : [
                `Most visited sites in the last ${HISTORY_WINDOW_DAYS} days:`,
                ...domains.map((d) => `- ${d.domain}: ${d.visits} visits`)
              ].join("\n"),
        preview:
          domains.length === 0 ? "No regular sites found" : `${domains.length} sites you use often`,
        data: { window_days: HISTORY_WINDOW_DAYS, domains }
      }
    }
  })
