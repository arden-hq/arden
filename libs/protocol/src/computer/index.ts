import { Schema } from "effect"
import { ComputerStepSchema } from "./schema.js"

export * from "./schema.js"

export const isComputerStep = Schema.is(ComputerStepSchema)

export const computerRoutes = {
  setup: "/computer/setup",
  install: "/computer/setup/install",
  stopInstall: "/computer/setup/stop",
  permissions: "/computer/setup/permissions",
  status: "/computer",
  preview: "/computer/preview",
  pause: "/computer/pause",
  resume: "/computer/resume"
}
