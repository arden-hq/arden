import {
  applyAppleAppModesUpdate,
  DEFAULT_APPLE_APP_MODES,
  type AppleAppModesUpdate
} from "@arden-hq/protocol/apple-apps"
import { AppleAppModesSchema } from "@arden-hq/protocol/effect/apple-apps"
import { Effect } from "effect"
import { AppleAppsStore, AppleAppsStoreError } from "../apple-apps/store.js"
import type { PersistenceDeps } from "./deps.js"
import { makeSettingsDocument } from "./settings-document.js"

export const APPLE_APPS_SETTINGS_NAMESPACE = "apple_apps_settings"

export const makeAppleAppsStore = Effect.fn("SqliteAppleAppsStore.make")(function* ({
  writer
}: Pick<PersistenceDeps, "writer">) {
  const document = yield* makeSettingsDocument({
    writer,
    namespace: APPLE_APPS_SETTINGS_NAMESPACE,
    label: "Apple apps settings",
    schema: AppleAppModesSchema,
    patchSchema: AppleAppModesSchema,
    defaults: DEFAULT_APPLE_APP_MODES,
    error: AppleAppsStoreError
  })
  return AppleAppsStore.of({
    modes: document.read,
    updateModes: (update: AppleAppModesUpdate) =>
      document.update((current) => applyAppleAppModesUpdate(current, update))
  })
})
