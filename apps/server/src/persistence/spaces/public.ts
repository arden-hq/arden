import { previewLine } from "@arden-hq/protocol/chat"
import {
  SPACE_CONVERSATION,
  LAST_LINE,
  SPACE_INSTRUCTIONS,
  SPACE_PAGE,
  SPACE_STATE,
  type LastLine,
  type Space,
  type SpaceDetail,
  type SpaceInstructions,
  type SpacePage
} from "@arden-hq/protocol/spaces"
import { publicMark } from "./mark.js"
import { INSTRUCTIONS_SOURCE, type SpaceDetailSummaryRecord, type SpaceRecord } from "./store.js"

const publicInstructions = (space: SpaceRecord): SpaceInstructions => {
  if (space.instructions === null) {
    return space.instructions_source === INSTRUCTIONS_SOURCE.manual
      ? { kind: SPACE_INSTRUCTIONS.cleared }
      : { kind: SPACE_INSTRUCTIONS.unwritten }
  }
  return space.instructions_source === INSTRUCTIONS_SOURCE.manual
    ? { kind: SPACE_INSTRUCTIONS.manual, text: space.instructions }
    : { kind: SPACE_INSTRUCTIONS.generated, text: space.instructions }
}

export const publicPage = (pagePath: string | null): SpacePage =>
  pagePath === null ? { kind: SPACE_PAGE.unbound } : { kind: SPACE_PAGE.bound, path: pagePath }

export const publicSpace = (space: SpaceRecord): Space => ({
  inference: space.inference,
  proactivity: space.proactivity,
  space_id: space.space_id,
  space_ref: space.space_ref,
  kind: space.kind,
  name: space.name,
  instructions: publicInstructions(space),
  page: publicPage(space.page_path),
  mark: publicMark(space.mark),
  created_at: space.created_at,
  updated_at: space.updated_at,
  state:
    space.archived_at === null
      ? { kind: SPACE_STATE.active }
      : { kind: SPACE_STATE.archived, archived_at: space.archived_at }
})

const publicLine = (line: string | null): LastLine =>
  line === null ? { kind: LAST_LINE.none } : { kind: LAST_LINE.line, text: line }

export const lastLine = (text: string | null): LastLine => publicLine(previewLine(text))

export const publicDetail = (detail: SpaceDetailSummaryRecord): SpaceDetail => ({
  conversation:
    detail.conversation_session_id === null
      ? { kind: SPACE_CONVERSATION.unopened }
      : { kind: SPACE_CONVERSATION.opened, session_id: detail.conversation_session_id },
  inference: detail.space.inference,
  proactivity: detail.space.proactivity,
  key: detail.space.space_id,
  space_ref: detail.space.space_ref,
  title: detail.space.name,
  page: publicPage(detail.space.page_path),
  instructions: publicInstructions(detail.space),
  counts: detail.counts
})
