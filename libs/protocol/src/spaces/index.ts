import { Schema } from "effect"
import { decoderFor, routeFor, strictEncoderFor } from "../common/boundary.js"
import { encodeSegment, routeSegment } from "../common/routes.js"
import {
  CreateSpaceInputSchema,
  PinnedSpacesInputSchema,
  SpaceArchiveResponseSchema,
  SpaceConversationResponseSchema,
  SpaceDetailSchema,
  SpaceEndConflictSchema,
  SpaceListResponseSchema,
  SpacePermanentDeleteResponseSchema,
  SpaceSchema,
  SpacesOverviewSchema,
  UpdateSpaceInputSchema
} from "./schema.js"

export * from "./schema.js"

export const isSpaceEndConflict = Schema.is(SpaceEndConflictSchema)

export const spaceDecoders = {
  archived: decoderFor(SpaceArchiveResponseSchema, "Invalid Space archive response"),
  deleted: decoderFor(SpacePermanentDeleteResponseSchema, "Invalid Space delete response"),
  space: decoderFor(SpaceSchema, "Invalid Space response"),
  list: decoderFor(SpaceListResponseSchema, "Invalid Space-list response"),
  overview: decoderFor(SpacesOverviewSchema, "Invalid Spaces overview"),
  detail: decoderFor(SpaceDetailSchema, "Invalid Space detail"),
  conversation: decoderFor(SpaceConversationResponseSchema, "Invalid Space conversation")
} as const

export const spaceRequests = {
  create: strictEncoderFor(CreateSpaceInputSchema, "Invalid create-Space request"),
  update: strictEncoderFor(UpdateSpaceInputSchema, "Invalid Space update"),
  pinned: strictEncoderFor(PinnedSpacesInputSchema, "Invalid pinned Spaces")
} as const

const spacePath = (suffix: string, message: string) =>
  routeFor(routeSegment(), (spaceId) => `/spaces/${encodeSegment(spaceId)}${suffix}`, message)

const itemRoute = spacePath("", "Invalid Space route")

export const spaceRoutes = {
  collection: "/spaces",
  overview: "/spaces/overview",
  pinned: "/spaces/pinned",
  archived: "/spaces/archived",
  item: itemRoute,
  byRef: routeFor(
    routeSegment(),
    (spaceRef) => `/spaces/by-ref/${encodeSegment(spaceRef)}`,
    "Invalid Space ref route"
  ),
  conversation: spacePath("/conversation", "Invalid Space-conversation route"),
  page: spacePath("/page", "Invalid Space-page route"),
  archive: (spaceId: string, { stop }: { readonly stop: boolean }): string =>
    `${itemRoute(spaceId)}?stop=${stop}`,
  permanentDelete: spacePath("/permanent", "Invalid Space permanent-delete route"),
  restore: spacePath("/restore", "Invalid Space-restore route"),
  instructions: spacePath("/instructions/generate", "Invalid Space-instructions route")
} as const
