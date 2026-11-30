import { execFileSync } from "node:child_process"
import { existsSync } from "node:fs"
import path from "node:path"
import { parseJson } from "./json-edge.mjs"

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

const mainCheckout = path.dirname(output(import.meta.dirname, "git", "rev-parse", "--path-format=absolute", "--git-common-dir"))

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
    .filter((tree) => tree.path !== undefined && tree.path !== mainCheckout)

const processCwds = () =>
  (quiet(mainCheckout, "lsof", "-d", "cwd", "-Fn") ?? "")
    .split("\n")
    .filter((line) => line.startsWith("n"))
    .map((line) => line.slice(1))

const mergedPr = (branch) => {
  const prs = parseJson(
    output(mainCheckout, "gh", "pr", "list", "--head", branch, "--state", "merged", "--json", "number,headRefOid", "--limit", "1")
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

const BUILD_OUTPUT = /(^|\/)(node_modules|dist|\.cache|release|out)\/|\.tsbuildinfo$|^apps\/desktop\/electron\/vendor\//

const ignoredWork = (folder) =>
  (quiet(folder, "git", "status", "--porcelain", "--ignored") ?? "!! (git status failed)")
    .split("\n")
    .filter((line) => line.startsWith("!! "))
    .map((line) => line.slice(3))
    .filter((entry) => !BUILD_OUTPUT.test(entry))

const verdict = (tree, cwds) => {
  if (!existsSync(tree.path)) return { remove: false, why: "its folder is gone (git worktree prune)" }
  if (tree.branch === undefined) return { remove: false, why: "detached HEAD" }
  const pr = mergedPr(tree.branch)
  if (pr === undefined) return { remove: false, why: "no merged PR" }
  if (tree.locked) return { remove: false, why: `PR #${pr.number} merged, but the worktree is locked` }
  if (quiet(tree.path, "git", "status", "--porcelain") !== "")
    return { remove: false, why: `PR #${pr.number} merged, but it has uncommitted changes` }
  const kept = ignoredWork(tree.path)
  if (kept.length > 0) return { remove: false, why: `PR #${pr.number} merged, but it holds ignored files: ${kept.slice(0, 3).join(", ")}` }
  const inside = cwds.filter((cwd) => cwd === tree.path || cwd.startsWith(`${tree.path}/`)).length
  if (inside > 0) return { remove: false, why: `PR #${pr.number} merged, but ${inside} process(es) run in it` }
  const extra = notInPr(tree, pr)
  if (extra.length > 0) return { remove: false, why: `PR #${pr.number} merged, but commits ${extra.join(", ")} are not in it` }
  return { remove: true, why: `PR #${pr.number} merged` }
}

const create = (name) => {
  if (name === undefined || !/^[\w.-]+$/.test(name)) fail("Usage: just new <name>")
  const target = path.resolve(mainCheckout, "..", `arden-${name}`)
  const branch = `${BRANCH_PREFIX}${name}`
  run(mainCheckout, "git", "fetch", "--quiet", "origin", "main")
  run(mainCheckout, "git", "worktree", "add", "--quiet", "-b", branch, target, "origin/main")
  run(target, "git", "branch", "--quiet", "--unset-upstream")
  run(target, "just", "install")
  console.log(`ready: ${target} on ${branch}`)
}

const finish = (args) => {
  const dryRun = args.includes("--dry-run")
  const name = args.find((arg) => !arg.startsWith("--"))
  const chosen = worktrees().filter(
    (tree) => name === undefined || path.basename(tree.path) === `arden-${name}` || tree.branch === `${BRANCH_PREFIX}${name}`
  )
  if (chosen.length === 0) fail(name === undefined ? "No worktrees besides the main checkout." : `No worktree arden-${name}.`)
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
      output(mainCheckout, "git", "branch", "-D", tree.branch)
      console.log(`removed ${label} and ${tree.branch}: ${why}`)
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
