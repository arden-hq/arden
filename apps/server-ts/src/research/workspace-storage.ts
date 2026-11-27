import { Schema } from "effect"

export class ResearchWorkspaceError extends Schema.TaggedError<ResearchWorkspaceError>()(
  "ResearchWorkspaceError",
  {
    reason: Schema.Literals([
      "invalid",
      "not_found",
      "conflict",
      "corrupt",
      "quota",
      "storage"
    ] as const),
    message: Schema.String,
    workspaceId: Schema.optionalKey(Schema.NonEmptyString),
    cause: Schema.optionalKey(Schema.Defect())
  }
) {}
