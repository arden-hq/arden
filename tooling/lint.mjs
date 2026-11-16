// oxlint runs JS plugin rules (the React Compiler rules and `arden/*`) on one
// thread per process, so the renderer files are split across processes. More
// than one process per two cores was slower: each also runs the native rules
// on every core.
import { execFileSync, spawn } from "node:child_process"
import { availableParallelism } from "node:os"
import { resolve } from "node:path"

const root = resolve(import.meta.dirname, "..")
const oxlint = resolve(root, "node_modules/oxlint/bin/oxlint")
const args = process.argv.slice(2)
const renderer = "apps/desktop/src"
const rendererShards = Math.max(1, Math.min(4, Math.floor(availableParallelism() / 2)))

const rendererFiles = () =>
  execFileSync(
    "git",
    ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", `${renderer}/*.ts`, `${renderer}/*.tsx`],
    { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }
  )
    .split("\0")
    .filter((path) => path !== "")

const wholeRepo = () => {
  const files = rendererFiles()
  const shards = Array.from({ length: rendererShards }, (_, shard) =>
    files.filter((_, index) => index % rendererShards === shard)
  ).filter((shard) => shard.length > 0)
  return [...shards.map((shard) => [...args, ...shard]), [...args, "--ignore-pattern", `${renderer}/**`]]
}

const shards = args.some((arg) => !arg.startsWith("-")) ? [args] : wholeRepo()

const lint = (shardArgs) =>
  new Promise((done) => {
    const child = spawn(
      process.execPath,
      [oxlint, "--report-unused-disable-directives-severity=error", ...shardArgs],
      { cwd: root, stdio: ["ignore", "pipe", "pipe"] }
    )
    let output = ""
    child.stdout.on("data", (chunk) => (output += chunk))
    child.stderr.on("data", (chunk) => (output += chunk))
    child.on("close", (code) => done({ code, output }))
  })

const results = await Promise.all(shards.map(lint))
for (const { output } of results) process.stdout.write(output)
process.exitCode = Math.max(...results.map(({ code }) => code ?? 1))
