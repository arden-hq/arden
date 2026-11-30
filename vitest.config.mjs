import { readdirSync } from "node:fs"
import { availableParallelism } from "node:os"

const workspaces = [
  ...readdirSync(new URL("./libs", import.meta.url), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => `libs/${entry.name}`),
  "apps/cli",
  "apps/server"
]

const defaultWorkers =
  process.env.CI === "true" || process.env.CI === "1"
    ? 2
    : Math.max(2, Math.min(4, Math.floor(availableParallelism() / 2)))

export default {
  resolve: { conditions: ["arden-source"] },
  ssr: { resolve: { conditions: ["arden-source"], externalConditions: ["arden-source"] } },
  test: {
    ...(process.cwd() === import.meta.dirname
      ? { projects: workspaces.map((root) => ({ extends: true, test: { name: root, root } })) }
      : {}),
    maxWorkers: defaultWorkers,
    testTimeout: 60_000,
    hookTimeout: 60_000
  }
}
