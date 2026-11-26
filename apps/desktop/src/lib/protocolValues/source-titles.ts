import type { SourceMetadata } from "@arden-hq/protocol/source-titles";

export const SOURCE_METADATA_STATUS = {
  resolved: "resolved",
  unavailable: "unavailable"
} as const satisfies Record<string, SourceMetadata["status"]>;
