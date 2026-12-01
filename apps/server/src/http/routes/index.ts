import { Layer } from "effect"
import type { RouteEntry } from "../route.js"
import { asideRoutes } from "./aside.js"
import { automationRoutes } from "./automations.js"
import { chatRoutes } from "./chat.js"
import { integrationRoutes } from "./integrations.js"
import { mobileRoutes } from "./mobile.js"
import { modelRoutes } from "./models.js"
import { permissionRoutes } from "./permissions.js"
import { runRoutes } from "./runs.js"
import { sessionItemRoutes } from "./session-items.js"
import { sessionRoutes } from "./sessions.js"
import { focusChoiceRoutes, spaceRoutes, taskProposalRoutes } from "./spaces.js"
import { storageRoutes } from "./storage.js"
import { healthRoutes, systemRoutes } from "./system.js"
import { wikiRoutes } from "./wiki.js"
import { workRoutes } from "./work.js"

const serviceRouteGroups = [
  systemRoutes,
  modelRoutes,
  integrationRoutes,
  sessionItemRoutes,
  spaceRoutes,
  focusChoiceRoutes,
  taskProposalRoutes,
  automationRoutes,
  permissionRoutes,
  storageRoutes,
  runRoutes,
  workRoutes,
  wikiRoutes,
  mobileRoutes,
  chatRoutes,
  asideRoutes,
  sessionRoutes
] as const

export const ardenEndpoints: ReadonlyArray<RouteEntry> = [
  ...healthRoutes.endpoints,
  ...serviceRouteGroups.flatMap((group) => group.endpoints)
]

export const healthRoutesLayer = healthRoutes.layer

export const serviceRoutesLayer = Layer.mergeAll(
  systemRoutes.layer,
  modelRoutes.layer,
  integrationRoutes.layer,
  sessionItemRoutes.layer,
  spaceRoutes.layer,
  focusChoiceRoutes.layer,
  taskProposalRoutes.layer,
  automationRoutes.layer,
  permissionRoutes.layer,
  storageRoutes.layer,
  runRoutes.layer,
  workRoutes.layer,
  wikiRoutes.layer,
  mobileRoutes.layer,
  chatRoutes.layer,
  asideRoutes.layer,
  sessionRoutes.layer
)
