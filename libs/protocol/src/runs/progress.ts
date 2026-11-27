import { eventTypeLiterals } from "../common/event-types.js"
import { RuntimeRunStatusSchema } from "../common/schema.js"
import {
  ModelResponseResetEventSchema,
  RunStartedEventSchema,
  runTerminalEventSchemas
} from "../chat/events/run.js"
import {
  ToolCallEndEventSchema,
  ToolCallResultEventSchema,
  ToolCallStartEventSchema
} from "../chat/events/tool.js"

export const RUN_PURPOSE = { none: "none", stated: "stated" } as const
export const TOOL_TITLE = { untitled: "untitled", titled: "titled" } as const

export interface RunProgress {
  readonly run_id: string
  readonly session_id: string
  readonly status: typeof RuntimeRunStatusSchema.Type
  readonly started_at: string
  readonly through_sequence: number
  readonly trace_removed: boolean
  readonly purpose:
    | { readonly kind: typeof RUN_PURPOSE.none }
    | { readonly kind: typeof RUN_PURPOSE.stated; readonly text: string }
  readonly active_tools: ReadonlyArray<{
    readonly tool_call_id: string
    readonly title:
      | { readonly kind: typeof TOOL_TITLE.untitled }
      | { readonly kind: typeof TOOL_TITLE.titled; readonly title: string }
  }>
}

export const RUN_PROGRESS_EVENT_TYPES: ReadonlySet<string> = eventTypeLiterals([
  ToolCallStartEventSchema,
  ToolCallEndEventSchema,
  ToolCallResultEventSchema,
  ModelResponseResetEventSchema,
  RunStartedEventSchema,
  ...runTerminalEventSchemas
])
