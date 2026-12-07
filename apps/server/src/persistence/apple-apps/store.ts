import type { AppleAppModes, AppleAppModesUpdate } from "@arden-hq/protocol/apple-apps"
import { Context, Effect, Schema } from "effect"
import { storeErrorFields } from "../errors.js"

export class AppleAppsStoreError extends Schema.TaggedError<AppleAppsStoreError>()(
  "AppleAppsStoreError",
  {
    ...storeErrorFields({
      operations: ["settings", "update_settings"],
      reasons: ["invalid", "storage"]
    })
  }
) {}

export class AppleAppsStore extends Context.Service<
  AppleAppsStore,
  {
    readonly modes: () => Effect.Effect<AppleAppModes, AppleAppsStoreError>
    readonly updateModes: (
      update: AppleAppModesUpdate
    ) => Effect.Effect<AppleAppModes, AppleAppsStoreError>
  }
>()("@arden-hq/server/persistence/apple-apps/AppleAppsStore") {}
