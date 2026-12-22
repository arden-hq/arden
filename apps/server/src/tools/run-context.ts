import type { SourcePassage } from "../content/content.js"
import { randomBytes } from "node:crypto"
import { Schema } from "effect"

import type { ChatApprovalMode } from "@arden-hq/protocol/chat"
import type { MailReply } from "../persistence/mail/store.js"
import type { MailAccessLookup } from "./mail-access.js"
import type { ActionHost } from "./action-host.js"
import type { AgentToolCatalog } from "./tool-catalog.js"
import type { ServerToolRun } from "../chat/runner-contract.js"
import type { OfferOutcome, PermissionsView } from "./permission-offer.js"
import type { OfferRequest } from "./permission-offer-facts.js"
import type { CodeModeHost, ScriptHost } from "../workflows/runtime/contract.js"
import type { BrowserObservationCheckpoint, BrowserPageView } from "../browser/observation.js"
export type { BrowserPageView } from "../browser/observation.js"
export type { ChatSendReceipt as SentReceipt } from "../persistence/chat/send-contracts.js"

type ReplyTo = (all: boolean) => MailReply

export interface ObservationRegistry {
  readonly rememberReply: (ref: string, resolve: ReplyTo) => void
  readonly replyTo: (ref: string, all: boolean) => MailReply | undefined
  readonly observeHead: (head: string) => void
  readonly observedHead: () => string | undefined
  readonly observe: (id: string, version: string) => void
  readonly observeIfUnseen: (id: string, version: string) => void
  readonly observed: (id: string) => string | undefined
  readonly snapshot: () => ObservationSnapshot
  readonly adopt: (snapshot: ObservationSnapshot) => void
}

export const ObservationSnapshotSchema = Schema.Struct({
  head: Schema.optionalKey(Schema.String),
  versions: Schema.Array(Schema.Tuple([Schema.String, Schema.String]))
})

type ObservationSnapshot = typeof ObservationSnapshotSchema.Type

export const observedKey = {
  mail: (ref: string): string => `mail:${ref}`,
  commandOutput: (handle: string): string => `command-output:${handle}`,
  task: (itemId: string): string => `task:${itemId}`,
  space: (spaceRef: string): string => `space:${spaceRef}`,
  skill: (name: string, resource: string | undefined): string =>
    resource === undefined ? `skill:${name}` : `skill:${name}/${resource}`,
  chatAction: (runId: string, toolCallId: string): string => `chat-action:${runId}:${toolCallId}`
} as const

const MAX_OBSERVATIONS = 256

export const makeObservationRegistry = (): ObservationRegistry => {
  const versions = new Map<string, string>()
  const replies = new Map<string, ReplyTo>()
  let head: string | undefined
  const observe = (id: string, version: string): void => {
    versions.delete(id)
    if (versions.size >= MAX_OBSERVATIONS) {
      const oldest = versions.keys().next().value
      if (oldest !== undefined) versions.delete(oldest)
    }
    versions.set(id, version)
  }
  const observeIfUnseen = (id: string, version: string): void => {
    if (!versions.has(id)) observe(id, version)
  }
  return {
    rememberReply: (ref, resolve) => {
      replies.delete(ref)
      if (replies.size >= MAX_OBSERVATIONS) {
        const oldest = replies.keys().next().value
        if (oldest !== undefined) replies.delete(oldest)
      }
      replies.set(ref, resolve)
    },
    replyTo: (ref, all) => replies.get(ref)?.(all),
    observeHead: (value: string): void => {
      head = value
    },
    observedHead: (): string | undefined => head,
    observe,
    observeIfUnseen,
    observed: (id: string): string | undefined => versions.get(id),
    snapshot: (): ObservationSnapshot => ({
      ...(head === undefined ? {} : { head }),
      versions: [...versions.entries()]
    }),
    adopt: (snapshot: ObservationSnapshot): void => {
      if (head === undefined && snapshot.head !== undefined) head = snapshot.head
      for (const [id, version] of snapshot.versions) observeIfUnseen(id, version)
    }
  }
}

export const BROWSER_SNAPSHOT_CLAIM = {
  claimed: "claimed",
  missing: "missing",
  other: "other",
  leased: "leased"
} as const

type BrowserSnapshotClaim =
  | { readonly kind: typeof BROWSER_SNAPSHOT_CLAIM.claimed; readonly revision: number }
  | { readonly kind: typeof BROWSER_SNAPSHOT_CLAIM.missing }
  | { readonly kind: typeof BROWSER_SNAPSHOT_CLAIM.other }
  | { readonly kind: typeof BROWSER_SNAPSHOT_CLAIM.leased }

export interface BrowserObservationRegistry {
  readonly checkpoint: (tabRef: string) => BrowserObservationCheckpoint
  readonly restore: (checkpoint: BrowserObservationCheckpoint) => void
  readonly observe: (
    tabRef: string,
    revision: number,
    targets: Readonly<Record<string, string>>,
    url?: string
  ) => string
  readonly describe: (tabRef: string, nodeRef: string) => string | undefined
  readonly latest: (tabRef: string) =>
    | {
        readonly ref: string
        readonly revision: number
        readonly targets: Readonly<Record<string, string>>
        readonly url?: string | undefined
        readonly text?: string | undefined
        readonly data?: Readonly<Record<string, unknown>> | undefined
        readonly scoped?: boolean | undefined
        readonly truncated?: boolean | undefined
      }
    | undefined
  readonly lastUrl: (tabRef: string) => string | undefined
  readonly setText: (
    tabRef: string,
    snapshotRef: string,
    text: string,
    options?: {
      readonly data?: Readonly<Record<string, unknown>>
      readonly scoped?: boolean
      readonly truncated?: boolean
    }
  ) => void
  readonly ownerOf: (tabRef: string) => string | undefined
  readonly rememberOwner: (tabRef: string, ownerSessionId: string) => void
  readonly forgetOwner: (tabRef: string) => void
  readonly consume: (
    tabRef: string,
    snapshotRef: string,
    toolCallId: string
  ) => BrowserSnapshotClaim
  readonly view: (tabRef: string) => BrowserPageView | undefined
  readonly remember: (tabRef: string, view: BrowserPageView | undefined) => void
  readonly forget: (tabRef: string, toolCallId: string) => void
  readonly lease: (tabRef: string, holderToolCallId: string) => (() => void) | undefined
  readonly mayUse: (tabRef: string, toolCallId: string | undefined) => boolean
  readonly nest: (toolCallId: string, parentToolCallId: string) => void
  readonly opened: (tabRef: string) => void
  readonly openedHere: (tabRef: string) => boolean
}

const MAX_BROWSER_OBSERVATIONS = 64

const randomSnapshotRef = (): string => `snap-${randomBytes(6).toString("hex")}`

export const makeBrowserObservationRegistry = ({
  newRef = randomSnapshotRef
}: { readonly newRef?: () => string } = {}): BrowserObservationRegistry => {
  const snapshots = new Map<
    string,
    {
      readonly ref: string
      readonly revision: number
      readonly targets: Readonly<Record<string, string>>
      readonly url?: string | undefined
      readonly text?: string | undefined
      readonly data?: Readonly<Record<string, unknown>> | undefined
      readonly scoped?: boolean | undefined
      readonly truncated?: boolean | undefined
    }
  >()
  const lastUrls = new Map<string, string>()
  const views = new Map<string, BrowserPageView>()
  const tabOwners = new Map<string, string>()
  const leases = new Map<string, string>()
  const openedTabs = new Map<string, true>()
  const parents = new Map<string, string>()
  const descends = (toolCallId: string | undefined, holder: string): boolean =>
    toolCallId !== undefined && (toolCallId === holder || descends(parents.get(toolCallId), holder))
  const mayUse = (tabRef: string, toolCallId: string | undefined): boolean => {
    const holder = leases.get(tabRef)
    return holder === undefined || descends(toolCallId, holder)
  }
  const bounded = <V>(map: Map<string, V>, tabRef: string, value: V): void => {
    map.delete(tabRef)
    if (map.size >= MAX_BROWSER_OBSERVATIONS) {
      const oldest = map.keys().next().value
      if (oldest !== undefined) map.delete(oldest)
    }
    map.set(tabRef, value)
  }
  return {
    checkpoint: (tabRef) => {
      const snapshot = snapshots.get(tabRef)
      const view = views.get(tabRef)
      return {
        tabRef,
        snapshot:
          snapshot === undefined
            ? null
            : {
                ref: snapshot.ref,
                revision: snapshot.revision,
                targets: snapshot.targets,
                ...(snapshot.url === undefined ? {} : { url: snapshot.url })
              },
        view:
          view === undefined
            ? null
            : {
                maxChars: view.maxChars,
                ...(view.url === undefined ? {} : { url: view.url }),
                ...(view.scope === undefined ? {} : { scope: view.scope }),
                ...(view.depth === undefined ? {} : { depth: view.depth })
              }
      }
    },
    restore: ({ tabRef, snapshot, view }) => {
      if (snapshot === null) {
        snapshots.delete(tabRef)
        lastUrls.delete(tabRef)
      } else {
        bounded(snapshots, tabRef, snapshot)
        if (snapshot.url !== undefined && snapshot.url.length > 0)
          bounded(lastUrls, tabRef, snapshot.url)
        else lastUrls.delete(tabRef)
      }
      if (view === null) views.delete(tabRef)
      else bounded(views, tabRef, view)
    },
    observe: (tabRef, revision, targets, url): string => {
      const ref = newRef()
      bounded(snapshots, tabRef, { ref, revision, targets, url })
      if (url !== undefined && url.length > 0) bounded(lastUrls, tabRef, url)
      else lastUrls.delete(tabRef)
      return ref
    },
    describe: (tabRef, nodeRef) => snapshots.get(tabRef)?.targets[nodeRef],
    latest: (tabRef) => {
      const latest = snapshots.get(tabRef)
      return latest === undefined
        ? undefined
        : {
            ref: latest.ref,
            revision: latest.revision,
            targets: latest.targets,
            url: latest.url,
            ...(latest.text === undefined ? {} : { text: latest.text }),
            ...(latest.data === undefined ? {} : { data: latest.data }),
            ...(latest.scoped === undefined ? {} : { scoped: latest.scoped }),
            ...(latest.truncated === undefined ? {} : { truncated: latest.truncated })
          }
    },
    lastUrl: (tabRef) => lastUrls.get(tabRef),
    setText: (tabRef, snapshotRef, text, options = {}): void => {
      const current = snapshots.get(tabRef)
      if (current === undefined || current.ref !== snapshotRef) return
      snapshots.set(tabRef, {
        ...current,
        text,
        ...(options.data === undefined ? {} : { data: options.data }),
        ...(options.scoped === undefined ? {} : { scoped: options.scoped }),
        ...(options.truncated === undefined ? {} : { truncated: options.truncated })
      })
    },
    ownerOf: (tabRef) => tabOwners.get(tabRef),
    rememberOwner: (tabRef, ownerSessionId): void => bounded(tabOwners, tabRef, ownerSessionId),
    forgetOwner: (tabRef): void => {
      tabOwners.delete(tabRef)
    },
    consume: (tabRef, snapshotRef, toolCallId): BrowserSnapshotClaim => {
      if (!mayUse(tabRef, toolCallId)) return { kind: BROWSER_SNAPSHOT_CLAIM.leased }
      const latest = snapshots.get(tabRef)
      if (latest === undefined) return { kind: BROWSER_SNAPSHOT_CLAIM.missing }
      if (latest.ref !== snapshotRef) return { kind: BROWSER_SNAPSHOT_CLAIM.other }
      snapshots.delete(tabRef)
      return { kind: BROWSER_SNAPSHOT_CLAIM.claimed, revision: latest.revision }
    },
    view: (tabRef) => views.get(tabRef),
    remember: (tabRef, view): void => {
      if (view === undefined) views.delete(tabRef)
      else bounded(views, tabRef, view)
    },
    lease: (tabRef, holder) => {
      if (!mayUse(tabRef, holder)) return undefined
      leases.set(tabRef, holder)
      return () => {
        if (leases.get(tabRef) === holder) leases.delete(tabRef)
      }
    },
    mayUse,
    nest: (toolCallId, parentToolCallId) => {
      parents.set(toolCallId, parentToolCallId)
    },
    forget: (tabRef, toolCallId): void => {
      if (mayUse(tabRef, toolCallId)) {
        snapshots.delete(tabRef)
        lastUrls.delete(tabRef)
      }
    },
    opened: (tabRef): void => bounded(openedTabs, tabRef, true),
    openedHere: (tabRef) => openedTabs.has(tabRef)
  }
}

export interface ServerRunContext extends ServerToolRun {
  readonly omittedSkills?: ReadonlySet<string>
  readonly offerSource?: (toolCallId: string, passages: ReadonlyArray<SourcePassage>) => void
  readonly localTools: () => Promise<ReadonlySet<string>>
  readonly agentTools: AgentToolCatalog["agentTools"]
  readonly approvalMode: ChatApprovalMode
  readonly mailAccess?: MailAccessLookup
  readonly revalidateAction?: () => Promise<void>
  readonly observations: ObservationRegistry
  readonly browserObservations: BrowserObservationRegistry
  readonly mayUseBrowserTab: (tabRef: string, toolCallId: string | undefined) => Promise<boolean>
  readonly codeMode: CodeModeHost
  readonly actions: ActionHost
  readonly scriptHost: ScriptHost
  readonly scriptHostFor: (run: ServerToolRun) => ScriptHost
  readonly offerPermission: (input: {
    readonly toolCallId: string
    readonly request: OfferRequest
  }) => Promise<OfferOutcome>
  readonly readPermissions: () => Promise<PermissionsView>
}
