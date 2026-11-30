import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, realpathSync } from "node:fs"
import path from "node:path"
import { parseJson, readJsonFileSync } from "./json-edge.mjs"

const LOCKED_LINE = "locked"
const WORKTREE_COMMAND = Object.freeze({
  new: "new",
  done: "done"
})

const BRANCH_PREFIX = process.env.ARDEN_BRANCH_PREFIX ?? ""

const fail = (message) => {
  console.error(message)
  process.exit(1)
}

const output = (cwd, command, ...args) =>
  execFileSync(command, args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim()

const run = (cwd, command, ...args) => execFileSync(command, args, { cwd, stdio: "inherit" })

const quiet = (cwd, command, ...args) => {
  try {
    return output(cwd, command, ...args)
  } catch {
    return undefined
  }
}

const mainCheckout = path.dirname(
  output(import.meta.dirname, "git", "rev-parse", "--path-format=absolute", "--git-common-dir")
)
const worktreesDir = path.resolve(mainCheckout, "..", "worktrees")

const isManagedWorktree = (treePath) => {
  const parent = path.dirname(treePath)
  const base = path.basename(treePath)
  return (
    parent === worktreesDir ||
    (parent === path.dirname(mainCheckout) && base.startsWith("arden-"))
  )
}

const worktrees = () =>
  output(mainCheckout, "git", "worktree", "list", "--porcelain")
    .split("\n\n")
    .map((block) => {
      const lines = block.split("\n")
      const field = (name) => lines.find((line) => line.startsWith(`${name} `))?.slice(name.length + 1)
      return {
        path: field("worktree"),
        head: field("HEAD"),
        branch: field("branch")?.replace(/^refs\/heads\//, ""),
        locked: lines.some((line) => line === LOCKED_LINE || line.startsWith("locked "))
      }
    })
    .filter((tree) => tree.path !== undefined && tree.path !== mainCheckout && isManagedWorktree(tree.path))

const processCwds = () => {
  const raw = quiet(mainCheckout, "lsof", "-d", "cwd", "-Fn")
  if (raw === undefined) return undefined
  return raw
    .split("\n")
    .filter((line) => line.startsWith("n"))
    .map((line) => line.slice(1))
}

const hasOrigin = () => quiet(mainCheckout, "git", "remote", "get-url", "origin") !== undefined

const mergedPr = (branch) => {
  const prs = parseJson(
    output(
      mainCheckout,
      "gh",
      "pr",
      "list",
      "--head",
      branch,
      "--state",
      "merged",
      "--json",
      "number,headRefOid",
      "--limit",
      "1"
    )
  )
  return prs[0]
}

const notInPr = (tree, pr) => {
  if (tree.head === pr.headRefOid) return []
  quiet(mainCheckout, "git", "fetch", "--quiet", "origin", `pull/${pr.number}/head`)
  const cherry = quiet(tree.path, "git", "cherry", pr.headRefOid, "HEAD")
  if (cherry === undefined) return ["(could not compare with the PR head)"]
  return cherry
    .split("\n")
    .filter((line) => line.startsWith("+ "))
    .map((line) => line.slice(2, 9))
}

const isAncestor = (commit, ancestor) =>
  quiet(mainCheckout, "git", "merge-base", "--is-ancestor", commit, ancestor) !== undefined

const BUILD_OUTPUT =
  /(^|\/)(node_modules|dist|\.cache|release|out)\/|\.tsbuildinfo$|^apps\/desktop\/electron\/vendor\//

const ignoredWork = (folder) =>
  (quiet(folder, "git", "status", "--porcelain", "--ignored") ?? "!! (git status failed)")
    .split("\n")
    .filter((line) => line.startsWith("!! "))
    .map((line) => line.slice(3))
    .filter((entry) => !BUILD_OUTPUT.test(entry))

const cloneTree = (source, destination) => {
  mkdirSync(path.dirname(destination), { recursive: true })
  try {
    execFileSync("cp", ["-c", "-R", "-P", source, destination], { stdio: "ignore" })
  } catch {}
}

const seedWorktreeCaches = (target) => {
  const mainElectronLink = path.join(mainCheckout, "apps/desktop/node_modules/electron")
  const targetElectronLink = path.join(target, "apps/desktop/node_modules/electron")
  if (existsSync(mainElectronLink) && existsSync(targetElectronLink)) {
    const mainElectron = realpathSync(mainElectronLink)
    const targetElectron = realpathSync(targetElectronLink)
    const mainVersion = readJsonFileSync(path.join(mainElectron, "package.json")).version
    const targetVersion = readJsonFileSync(path.join(targetElectron, "package.json")).version
    const mainDist = path.join(mainElectron, "dist")
    const targetDist = path.join(targetElectron, "dist")
    if (mainVersion === targetVersion && existsSync(mainDist) && !existsSync(targetDist)) {
      cloneTree(mainDist, targetDist)
      const mainPathTxt = path.join(mainElectron, "path.txt")
      const targetPathTxt = path.join(targetElectron, "path.txt")
      if (existsSync(mainPathTxt) && !existsSync(targetPathTxt)) cloneTree(mainPathTxt, targetPathTxt)
    }
  }

  const mainCompilerCache = path.join(mainCheckout, "node_modules/.cache/check-compiler")
  const targetCompilerCache = path.join(target, "node_modules/.cache/check-compiler")
  if (existsSync(mainCompilerCache) && !existsSync(targetCompilerCache)) {
    cloneTree(mainCompilerCache, targetCompilerCache)
  }
}

const mergeStatus = (tree) => {
  if (hasOrigin()) {
    const pr = mergedPr(tree.branch)
    if (pr === undefined) return { merged: false, why: "no merged PR" }
    const extra = notInPr(tree, pr)
    if (extra.length > 0)
      return { merged: false, why: `PR #${pr.number} merged, but commits ${extra.join(", ")} are not in it` }
    return { merged: true, label: `PR #${pr.number} merged` }
  }
  if (tree.head !== undefined && isAncestor(tree.head, "refs/heads/main")) {
    return { merged: true, label: "merged into local main" }
  }
  return { merged: false, why: "not merged into local main (no origin remote)" }
}

const verdict = (tree, cwds) => {
  if (!existsSync(tree.path)) return { remove: false, why: "its folder is gone (git worktree prune)" }
  if (tree.branch === undefined) return { remove: false, why: "detached HEAD" }
  const status = mergeStatus(tree)
  if (!status.merged) return { remove: false, why: status.why }
  if (tree.locked) return { remove: false, why: `${status.label}, but the worktree is locked` }
  if (quiet(tree.path, "git", "status", "--porcelain") !== "")
    return { remove: false, why: `${status.label}, but it has uncommitted changes` }
  const kept = ignoredWork(tree.path)
  if (kept.length > 0)
    return { remove: false, why: `${status.label}, but it holds ignored files: ${kept.slice(0, 3).join(", ")}` }
  if (cwds === undefined) return { remove: false, why: `${status.label}, but could not inspect running processes` }
  const inside = cwds.filter((cwd) => cwd === tree.path || cwd.startsWith(`${tree.path}/`)).length
  if (inside > 0) return { remove: false, why: `${status.label}, but ${inside} process(es) run in it` }
  return { remove: true, why: status.label }
}

const isValidName = (name) =>
  name !== undefined &&
  /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name) &&
  name !== "." &&
  name !== ".." &&
  !name.includes("..") &&
  !name.toLowerCase().includes(".app")

const create = (name) => {
  if (!isValidName(name)) fail("Usage: just new <name> (letters, digits, ., _, -; no .app)")
  const target = path.join(worktreesDir, name)
  const branch = `${BRANCH_PREFIX}${name}`
  if (existsSync(target)) fail(`Worktree already exists: ${target}`)
  if (quiet(mainCheckout, "git", "show-ref", "--verify", "--quiet", `refs/heads/${branch}`) !== undefined) {
    fail(`Branch already exists: ${branch}`)
  }
  const baseRef = (() => {
    if (hasOrigin()) {
      run(mainCheckout, "git", "fetch", "--quiet", "origin", "main")
      return "origin/main"
    }
    console.warn("[worktree] no origin remote; branching from local main")
    return "refs/heads/main"
  })()
  mkdirSync(worktreesDir, { recursive: true })
  run(mainCheckout, "git", "worktree", "add", "--quiet", "--no-track", "-b", branch, target, baseRef)
  run(target, "just", "install")
  seedWorktreeCaches(target)
  console.log(`ready: ${target} on ${branch}`)
}

const finish = (args) => {
  const dryRun = args.includes("--dry-run")
  const name = args.find((arg) => !arg.startsWith("--"))
  const chosen = worktrees().filter(
    (tree) =>
      name === undefined ||
      path.basename(tree.path) === name ||
      path.basename(tree.path) === `arden-${name}` ||
      tree.branch === `${BRANCH_PREFIX}${name}` ||
      tree.branch === name
  )
  if (chosen.length === 0) {
    fail(name === undefined ? "No managed worktrees besides the main checkout." : `No worktree ${name}.`)
  }
  const cwds = processCwds()
  for (const tree of chosen) {
    const label = path.basename(tree.path)
    try {
      const { remove, why } = verdict(tree, cwds)
      if (!remove || dryRun) {
        console.log(`${remove ? "would remove" : "kept"} ${label}: ${why}`)
        continue
      }
      output(mainCheckout, "git", "worktree", "remove", tree.path)
      try {
        output(mainCheckout, "git", "branch", "-D", tree.branch)
        console.log(`removed ${label} and ${tree.branch}: ${why}`)
      } catch (branchError) {
        process.exitCode = 1
        console.log(
          `removed ${label}, but kept branch ${tree.branch}: ${String(branchError.stderr ?? branchError.message).trim().split("\n")[0]}`
        )
      }
    } catch (error) {
      process.exitCode = 1
      console.log(`kept ${label}: ${String(error.stderr ?? error.message).trim().split("\n")[0]}`)
    }
  }
}

const [command, ...args] = process.argv.slice(2)
switch (command) {
  case WORKTREE_COMMAND.new:
    create(args[0])
    break
  case WORKTREE_COMMAND.done:
    finish(args)
    break
  default:
    fail("Usage: node tooling/worktree.mjs new <name> | done [name] [--dry-run]")
}
