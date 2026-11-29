import type { AppDestination as ProtocolDestination } from "@arden-hq/protocol";

export type AppDestination =
  | Exclude<ProtocolDestination, { kind: "home" } | { kind: "task" }>
  | { readonly kind: "home"; readonly newChatSpaceId?: string | null }
  | { readonly kind: "task"; readonly item_id: string; readonly file?: number };
