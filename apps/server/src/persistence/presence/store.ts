import type { OwnerPresenceInput } from "@arden-hq/protocol/runs"
import { Context, type Effect } from "effect"
import type { WorkStoreError } from "../work/store.js"

export class OwnerPresenceStore extends Context.Service<
  OwnerPresenceStore,
  {
    readonly record: (input: OwnerPresenceInput) => Effect.Effect<void, WorkStoreError>
  }
>()("@arden-hq/server/persistence/OwnerPresenceStore") {}
