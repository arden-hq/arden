// Which engine the desktop uses.
//
// The desktop reads the engine packages (@arden-hq/*) from `.engine`, a folder git ignores.
// package.json names them by path (link:../../.engine/…), so package.json and bun.lock stay the
// same whichever engine is in use. `.engine` is a symlink to one of two places:
//
//   just engine sync    the commit in .engine-pin, checked out and built once per machine under
//                       ~/.cache/arden-engine/<commit> (`just install` and CI run this)
//   just engine local   your ../engine checkout, to change both repos together
//   just engine pin     write ../engine's HEAD (or the ref you give) to .engine-pin
//   just engine check   fail unless the engine in use is exactly the pinned commit, with no
//                       uncommitted change (`just check` and CI run this)
//
// The engine releases to npm on its own schedule; the app never waits for a release. To use a
// newer engine, push the engine commit to any branch on GitHub and run `just engine pin`.

import { execFileSync } from "node:child_process"
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import path from "node:path"

const root = path.resolve(import.meta.dirname, "..")
const manifestPath = path.join(root, "apps/desktop/package.json")
const pinPath = path.join(root, ".engine-pin")
const enginePath = path.join(root, ".engine")
const siblingEngine = path.resolve(root, "../engine")
const cacheRoot =
  process.env.ARDEN_ENGINE_CACHE ?? path.join(process.env.XDG_CACHE_HOME ?? path.join(homedir(), ".cache"), "arden-engine")
const ENGINE_URL = "https://github.com/arden-hq/arden-engine.git"

/** Every engine package the desktop may name, and its folder in the engine repo. */
const ENGINE_PACKAGES = {
  "@arden-hq/answer-ui": "libs/answer-ui",
  "@arden-hq/protocol": "libs/protocol",
  "@arden-hq/server": "apps/server-ts",
  "@arden-hq/sqlite-thread": "libs/sqlite-thread",
  "@arden-hq/std": "libs/std"
}
const linkSpec = (name) => `link:../../.engine/${ENGINE_PACKAGES[name]}`

const fail = (message) => {
  console.error(message)
  process.exit(1)
}
const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim()
const gitOk = (cwd, ...args) => {
  try {
    git(cwd, ...args)
    return true
  } catch {
    return false
  }
}
const run = (cwd, command, ...args) => execFileSync(command, args, { cwd, stdio: "inherit" })

const readPin = () => {
  if (!existsSync(pinPath)) fail("No .engine-pin: run `just engine pin` with ../engine checked out.")
  const pin = readFileSync(pinPath, "utf8").trim()
  if (!/^[0-9a-f]{40}$/.test(pin)) fail(`.engine-pin must hold one full commit hash; it holds "${pin}".`)
  return pin
}

const pointAt = (target) => {
  rmSync(enginePath, { force: true, recursive: lstatSync(enginePath, { throwIfNoEntry: false })?.isSymbolicLink() !== true })
  symlinkSync(target, enginePath, "dir")
}

const isLocal = () =>
  lstatSync(enginePath, { throwIfNoEntry: false })?.isSymbolicLink() === true &&
  realpathSync(enginePath) === realpathSync(siblingEngine)

/** The pinned commit, checked out and built in the machine's cache; returns its folder. */
const pinnedCheckout = (pin) => {
  const checkout = path.join(cacheRoot, pin)
  const built = `${checkout}.built`
  if (existsSync(built)) return checkout
  mkdirSync(cacheRoot, { recursive: true })
  // Built beside the final folder and renamed, so two worktrees that sync at once do not share a half-built one.
  const work = `${checkout}.${process.pid}.tmp`
  rmSync(work, { recursive: true, force: true })
  const hasCommit = existsSync(siblingEngine) && gitOk(siblingEngine, "cat-file", "-e", `${pin}^{commit}`)
  console.log(`Engine ${pin.slice(0, 7)}: checking out and building (once per machine)…`)
  if (hasCommit) run(root, "git", "clone", "--quiet", "--no-checkout", siblingEngine, work)
  else {
    run(root, "git", "init", "--quiet", work)
    run(work, "git", "fetch", "--quiet", "--depth=1", ENGINE_URL, pin)
  }
  run(work, "git", "checkout", "--quiet", "--detach", pin)
  run(work, "bun", "install", "--frozen-lockfile")
  run(work, "bun", "run", "build:libs")
  run(work, "bun", "run", "build:server")
  rmSync(checkout, { recursive: true, force: true })
  renameSync(work, checkout)
  writeFileSync(built, `${new Date().toISOString()}\n`)
  return checkout
}

const sync = () => {
  const pin = readPin()
  pointAt(pinnedCheckout(pin))
  console.log(`The desktop uses engine ${pin.slice(0, 7)} (.engine-pin).`)
}

const local = () => {
  if (!existsSync(path.join(siblingEngine, ".git"))) fail("No engine checkout at ../engine.")
  pointAt(path.relative(root, siblingEngine))
  console.log(
    "The desktop uses your ../engine checkout. Build it there after a change (`just build`). Before you commit here: push the engine commit, then `just engine pin`."
  )
}

const pin = (ref = "HEAD") => {
  if (!existsSync(path.join(siblingEngine, ".git"))) fail("No engine checkout at ../engine.")
  if (!gitOk(siblingEngine, "rev-parse", "--verify", "--quiet", `${ref}^{commit}`)) fail(`../engine has no commit "${ref}".`)
  const commit = git(siblingEngine, "rev-parse", `${ref}^{commit}`)
  if (git(siblingEngine, "branch", "--remotes", "--contains", commit) === "")
    fail(`Engine commit ${commit.slice(0, 7)} is not on GitHub: push it (any branch), then pin it. CI builds the engine from GitHub.`)
  writeFileSync(pinPath, `${commit}\n`)
  console.log(`Pinned engine ${commit.slice(0, 7)}: ${git(siblingEngine, "log", "-1", "--format=%s", commit)}`)
  if (!isLocal()) sync()
}

const check = () => {
  const pinned = readPin()
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"))
  const wrong = ["dependencies", "devDependencies"].flatMap((section) =>
    Object.entries(manifest[section] ?? {})
      .filter(([name]) => name.startsWith("@arden-hq/"))
      .filter(([name, spec]) => ENGINE_PACKAGES[name] === undefined || spec !== linkSpec(name))
      .map(([name, spec]) =>
        ENGINE_PACKAGES[name] === undefined
          ? `${name}: add its engine folder to ENGINE_PACKAGES in tooling/engine-source.mjs`
          : `${name}: "${spec}" must be "${linkSpec(name)}"`
      )
  )
  if (wrong.length > 0) fail(["apps/desktop/package.json names the engine another way:", ...wrong.map((line) => `  ${line}`)].join("\n"))
  if (!existsSync(enginePath)) fail("No engine in .engine: run `just engine sync`.")
  const head = git(enginePath, "rev-parse", "HEAD")
  if (head !== pinned)
    fail(
      `The engine in use is ${head.slice(0, 7)}, and .engine-pin names ${pinned.slice(0, 7)}. Push the engine commit and run \`just engine pin\`, or run \`just engine sync\` to go back to the pin.`
    )
  const dirty = git(enginePath, "status", "--porcelain")
  if (dirty !== "")
    fail(`The engine in use has uncommitted changes, so this check did not test the pinned commit:\n${dirty}\nCommit and push them in the engine, then \`just engine pin\`.`)
}

const modes = { sync, local, pin, check }
const mode = modes[process.argv[2] ?? ""]
if (mode === undefined) fail("Usage: node tooling/engine-source.mjs sync | local | pin [ref] | check")
mode(...process.argv.slice(3))
