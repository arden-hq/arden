import { decoderFor } from "../common/boundary.js"
import { SourceTitleResponseSchema } from "./schema.js"

export const sourceTitleRoute = "/source-titles"
export type { SourceLink, SourceMetadataInput, SourceMetadata, SourceProvider } from "./schema.js"
export {
  SOURCE_DATE,
  SOURCE_INPUT,
  SOURCE_LINK,
  SOURCE_METADATA_STATUS,
  SOURCE_PLACE_KIND,
  SOURCE_PROVIDER,
  SOURCE_UNAVAILABLE
} from "./schema.js"

export const sourceTitleDecoders = {
  response: decoderFor(SourceTitleResponseSchema, "Invalid source titles")
} as const
