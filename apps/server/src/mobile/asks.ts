import {
  APPROVAL_CARD,
  APPROVAL_DIFF,
  APPROVAL_PREVIEW,
  COMMAND_BODY_LABEL,
  PRESENTATION_BODY,
  previewLine,
  type ApprovalPresentation
} from "@arden-hq/protocol/chat"
import {
  MOBILE_FILING,
  type MobileAsk,
  type MobileChange,
  type MobileDetail,
  type MobileFiling
} from "@arden-hq/protocol/mobile"
import {
  APPROVAL_TEXT,
  isConnectionApproval,
  RUN_QUESTION_STATUS,
  type RunApproval
} from "@arden-hq/protocol/runs"
import { grantedOnlyInTheApp, type ToolDisplay } from "@arden-hq/protocol/tools"
import { namedTool } from "@arden-hq/protocol/views"
import { type StoredRunQuestion } from "../persistence/runs/stored-question.js"

export interface AskPlace {
  readonly name: string | undefined
  readonly spaceId: string | undefined
  readonly home: boolean
  readonly onboarding: boolean
}

export const filingOf = (spaceId: string | null | undefined): MobileFiling =>
  spaceId === undefined || spaceId === null
    ? { kind: MOBILE_FILING.loose }
    : { kind: MOBILE_FILING.space, space_id: spaceId }

const detailOf = (text: string | null | undefined): MobileDetail =>
  text === undefined || text === null ? { kind: "plain" } : { kind: "detailed", text }

const oneLine = (text: string | null | undefined): string | undefined =>
  previewLine(text ?? null) ?? undefined

const presentationOf = (approval: RunApproval): ApprovalPresentation | undefined =>
  approval.card.kind === APPROVAL_CARD.presented ? approval.card.presentation : undefined

const previewOf = (approval: RunApproval): string | undefined =>
  approval.preview.kind === APPROVAL_PREVIEW.preview ? approval.preview.text : undefined

const descriptionOf = (approval: RunApproval): string | undefined =>
  approval.description.kind === APPROVAL_TEXT.text ? approval.description.text : undefined

export function mobileAsks({
  questions,
  approvals,
  places,
  spaceNames,
  displayOf
}: {
  readonly questions: ReadonlyArray<StoredRunQuestion>
  readonly approvals: ReadonlyArray<RunApproval>
  readonly places: ReadonlyMap<string, AskPlace>
  readonly spaceNames: ReadonlyMap<string, string>
  readonly displayOf: (toolName: string) => ToolDisplay | undefined
}): MobileAsk[] {
  const where = (sessionId: string) => {
    const place = places.get(sessionId)
    const spaceId = place?.spaceId
    const spaceName = spaceId === undefined ? undefined : spaceNames.get(spaceId)
    return {
      session_id: sessionId,
      space: filingOf(spaceId),
      place: (place?.home === true ? spaceName : place?.name?.trim()) || spaceName || "untitled"
    }
  }
  const open = questions.filter(
    (q) =>
      q.status === RUN_QUESTION_STATUS.open &&
      places.get(q.destination_session_id)?.onboarding !== true
  )
  const toQuestion = (asked: StoredRunQuestion): MobileAsk => ({
    kind: "question",
    question_id: asked.question_id,
    run_id: asked.run_id,
    ...where(asked.destination_session_id),
    asked_at: asked.created_at,
    prompt: asked.content.prompt,
    detail: detailOf(asked.content.detail),
    multiple: asked.content.multiple === true,
    options: asked.content.choices.map((c) => ({
      id: c.id,
      label: c.label,
      detail: detailOf(c.detail)
    }))
  })
  return [
    ...open.filter((q) => q.context.task !== null).map(toQuestion),
    ...open.filter((q) => q.context.task === null).map(toQuestion),
    ...approvals
      .filter((a) => !isConnectionApproval(a) && !grantedOnlyInTheApp(displayOf(a.tool_name)))
      .sort((a, b) => a.at.localeCompare(b.at))
      .map((approval): MobileAsk => ({
        kind: "approval",
        run_id: approval.run_id,
        tool_id: approval.tool_call_id,
        ...where(approval.destination_session_id),
        asked_at: approval.at,
        title: approvalTitle(approval),
        change: approvalChange(approval)
      }))
  ]
}

const approvalTitle = (approval: RunApproval): string =>
  oneLine(presentationOf(approval)?.title) ??
  oneLine(descriptionOf(approval)) ??
  oneLine(previewOf(approval)) ??
  namedTool({ name: approval.tool_name, displayName: null })

function approvalChange(approval: RunApproval): MobileChange {
  const files =
    approval.diff.kind === APPROVAL_DIFF.diff ? parseUnifiedDiff(approval.diff.patch) : []
  if (files.length > 0) return { kind: "diff", files }
  const presentation = presentationOf(approval)
  if (
    presentation?.body.kind === PRESENTATION_BODY.body &&
    presentation.body.label === COMMAND_BODY_LABEL
  )
    return { kind: "command", command: presentation.body.text }
  const mail = approval.actions.detail
  if (mail.kind === "mail") {
    const files = presentation?.attachments.map((attachment) => attachment.name) ?? []
    const headers = [
      `From: ${mail.from}`,
      `To: ${mail.to.join(", ")}`,
      ...(mail.cc.length ? [`Cc: ${mail.cc.join(", ")}`] : []),
      `Subject: ${mail.subject}`,
      ...(files.length ? [`Attachments: ${files.join(", ")}`] : [])
    ]
    return { kind: "summary", text: [...headers, "", mail.body].join("\n") }
  }
  const fields = (presentation?.fields ?? [])
    .filter((f) => f.value.trim().length > 0)
    .slice(0, 2)
    .map((f) => `${f.label}: ${f.value}`)
    .join(" · ")
  return {
    kind: "summary",
    text:
      oneLine(previewOf(approval)) ??
      oneLine(descriptionOf(approval)) ??
      oneLine(fields) ??
      approvalTitle(approval)
  }
}

type DiffFile = Extract<MobileChange, { readonly kind: "diff" }>["files"][number]

function parseUnifiedDiff(patch: string): DiffFile[] {
  const files: Array<{ file: string; lines: DiffFile["lines"][number][] }> = []
  let label: string | undefined
  let current: (typeof files)[number] | undefined
  let inHunk = false
  for (const line of patch.split(/\r?\n/)) {
    if (line.startsWith("Index: ")) {
      label = line.slice(7).trim()
      inHunk = false
    } else if (!inHunk && line.startsWith("+++ ")) {
      const named = (line.slice(4).split("\t")[0]?.trim() ?? "").replace(/^[ab]\//, "")
      label = named === "" || named === "/dev/null" ? label : named
    } else if (line.startsWith("@@")) {
      inHunk = true
      if (current === undefined || current.file !== (label ?? "")) {
        current = { file: label ?? "", lines: [] }
        files.push(current)
      }
    } else if (line.startsWith("diff --git ") || line.startsWith("===")) {
      inHunk = false
    } else if (inHunk && current !== undefined) {
      if (line.startsWith("+")) current.lines.push({ kind: "added", text: line.slice(1) })
      else if (line.startsWith("-")) current.lines.push({ kind: "removed", text: line.slice(1) })
      else if (line.startsWith(" ")) current.lines.push({ kind: "context", text: line.slice(1) })
    }
  }
  return files.filter((file) => file.lines.length > 0)
}
