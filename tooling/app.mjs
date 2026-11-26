import { execFileSync, spawnSync } from "node:child_process"
import net from "node:net"
import path from "node:path"
import { engineInUse, install, staleReason } from "./install.mjs"
import { ERRNO } from "./node-values.mjs"

const root = path.resolve(import.meta.dirname, "..")
const DEV_PORT = 5175
const MODES = {
  dev: { build: false, flags: [] },
  built: { build: true, flags: ["--built"] },
  test: { build: false, flags: ["--ephemeral"] }
}

const fail = (message) => {
  console.error(message)
  process.exit(1)
}

const lsof = (...args) => {
  try {
    return execFileSync("lsof", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })
  } catch {
    return ""
  }
}

const portHolders = (port) =>
  lsof("-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-t")
    .split("\n")
    .filter((line) => line !== "")
    .map((pid) => ({
      pid,
      cwd: lsof("-a", "-p", pid, "-d", "cwd", "-Fn")
        .split("\n")
        .find((line) => line.startsWith("n"))
        ?.slice(1)
    }))

const portTaken = (port) =>
  new Promise((resolve) => {
    const probe = net.createServer()
    probe.once("error", (error) => resolve(error.code === ERRNO.eaddrinuse))
    probe.listen(port, "127.0.0.1", () => probe.close(() => resolve(false)))
  })

const OWN_PORT_FLAGS = ["--ephemeral", "--built", "--profile="]
const usesDevPort = (flags) => !flags.some((flag) => OWN_PORT_FLAGS.some((own) => flag.startsWith(own)))

const run = (args) => {
  const result = spawnSync("bun", args, { cwd: root, stdio: "inherit" })
  if (result.status !== 0) process.exit(result.status ?? 1)
}

const given = process.argv.slice(2)
const [name, ...flags] = given[0] === undefined || given[0].startsWith("--") ? ["dev", ...given] : given
const mode = MODES[name]
if (mode === undefined) fail(`Usage: just app [${Object.keys(MODES).join("|")}] [flags for scripts/dev.mjs]`)

if (usesDevPort([...mode.flags, ...flags]) && (await portTaken(DEV_PORT))) {
  const holders = portHolders(DEV_PORT)
  fail(
    [
      `Port ${DEV_PORT} is taken:`,
      ...(holders.length > 0
        ? holders.map(({ pid, cwd }) => `  pid ${pid} in ${cwd ?? "an unknown folder"}`)
        : ["  by a process this shell cannot see"])
    ].join("\n")
  )
}

const reason = staleReason()
if (reason !== undefined) {
  console.log(`[arden] ${reason}: installing first`)
  try {
    install(engineInUse())
  } catch (error) {
    process.exit(error.status ?? 1)
  }
}

process.on("SIGINT", () => {})
if (mode.build) run(["run", "--cwd", "apps/desktop", "build"])
run(["run", "--cwd", "apps/desktop", "dev", ...mode.flags, ...flags])
