import { truncateToolResult, type ToolEntry } from "@arden-hq/loop"
import { Predicate, Schema } from "effect"
import type { ManagedOutputWriter } from "../artifacts/managed-output/managed-output.js"
import { observedKey, type ServerRunContext } from "./run-context.js"
import { networkReach, ShellAccessSchema } from "./shell-policy.js"
import { selectText, textSelectFields } from "./text-select.js"
import { toolRefusal } from "./tool-failure.js"
import { defaultInt, optBool, optDesc, optInt, optStr, readTextPage, strField } from "./tool-kit.js"

export const MAX_YIELD_INPUT_MS = 300_000
const MAX_COMMAND_LENGTH = 128_000

export const yieldTime = (description: string): Schema.optionalKey<Schema.Int> =>
  optInt(description, 250, MAX_YIELD_INPUT_MS)

const ExecuteSchema = Schema.Struct({
  cmd: strField(
    "Bash source passed to /bin/bash -c (1-128,000 characters). Each call starts a fresh process: quote paths and include all shell state the command needs.",
    1,
    MAX_COMMAND_LENGTH
  ),
  workdir: optStr(
    "Directory to run in. Defaults to the current Local folder, must be inside allowed roots, and is required when no Local folder is set.",
    1,
    4_096
  ),
  access: optDesc(
    ShellAccessSchema,
    'Where the command runs. "sandbox" (the code-agent default): reads everything except secret folders, writes only the Local folder and temp, no network. "network": the same sandbox plus connections to other machines (not localhost or local sockets), for downloads, package installs, git over https and remote APIs; it follows the approval mode. "host" (the ordinary-Chat default): no sandbox, as the user would, behind approval; use it for ssh, saved logins or keys, and changes outside the Local folder.'
  ),
  tty: optBool("Keep terminal input open for interaction. Defaults to false, with input closed."),
  yield_time_ms: yieldTime(
    "With interactive sessions, wait this many milliseconds before returning the session ID. Defaults to 10,000 and is capped at 30,000. Ignored without interactive sessions."
  )
})

const OutputSchema = Schema.Struct({
  ref: strField("The exact private output reference returned by this run's command.", 1, 256),
  offset: defaultInt("First line to read, starting at 1.", 1, { min: 1, max: 20_000_000 }),
  limit: defaultInt("Number of lines to return, up to 400.", 100, { min: 1, max: 400 }),
  ...textSelectFields
}).annotate({
  description:
    "Read saved command output without running another process. Omit cmd and all execution options."
})

export const CommandInputSchema = Schema.Union([
  ExecuteSchema,
  Schema.Struct({ read_output: OutputSchema })
])

export const commandDescription = [
  "Run one Bash command in a fresh local process. A nonzero exit fails the call with the output and exit code. No shell state persists between calls.",
  "Ordinary Chats default to host access; code agents default to their own folder's sandbox. A sandboxed command needs a workdir inside a folder a rule lets Arden change.",
  "The sandbox reads the whole machine except secret folders (ssh and gpg keys, cloud logins, keychains, browser profiles, Arden's data), so installed CLIs, virtualenvs and toolchains run; it writes only its Local folder and temporary directories, has no network, and may list processes but signal only ones it started.",
  "When a command needs more, run it again with the narrowest escalation instead of working around the sandbox: access=network when it only needs the network (a download, a package install, git over https, an API); access=host when it needs ssh, the user's saved logins or keys, Git config or a new repository (git init, clone, worktree add, remote add, git config; on macOS add, commit, branch, checkout and stash work in the sandbox), or changes outside the Local folder. Both follow the approval mode.",
  `Approved network access reaches ${networkReach()}.`,
  "Host access runs with no sandbox, with the user's HOME and PATH but without credential environment variables, and follows the chat's approval mode (the user may require their own approval for every host command). In a run no one is watching (an Automation, a Task's job, an agent a chat started), a host command that needs approval does not run then: its card waits for the user in this run's chat, and approving it runs the command. Skip it, finish the rest, and say in your report that it waits on the user's approval.",
  "Cancellation after the process starts can leave side effects with unknown outcome, so inspect state before retrying."
].join(" ")

export const projectCommandEntry = (entry: ToolEntry, tools: ReadonlySet<string>): ToolEntry => {
  const interactive = tools.has("write_stdin")
  const readOutput = !tools.has("file_read")
  const properties = entry.parameters["properties"]
  if (!Predicate.isObject(properties)) throw new Error("Missing command properties")
  const args = Object.fromEntries(
    Object.entries(properties).filter(
      ([name]) => (interactive || name !== "tty") && (readOutput || name !== "read_output")
    )
  )
  const description = [
    entry.description,
    interactive
      ? "If the command is still running after yield_time_ms, use write_stdin with its session ID to poll, type or stop it."
      : "Use noninteractive commands. Input is closed and this call waits for exit for up to 5 minutes. It stops the process on timeout.",
    readOutput &&
      "To inspect a saved result from this run, pass only read_output with its ref and either offset and limit or grep. This starts no process.",
    tools.has("file_write") &&
      "Put file content, embedded data and multi-step scripts in a file with file_write first. Keep the command short.",
    !readOutput && "Prefer file_read for ordinary reads."
  ]
    .filter(Boolean)
    .join(" ")
  return {
    ...entry,
    description,
    parameters: {
      ...entry.parameters,
      properties: args,
      ...(readOutput
        ? {}
        : {
            required: [
              ...new Set([
                ...(Array.isArray(entry.parameters["required"])
                  ? entry.parameters["required"]
                  : []),
                "cmd"
              ])
            ]
          })
    }
  }
}

export const readCommandOutput = async (
  outputs: Pick<ManagedOutputWriter, "read" | "resolve">,
  run: ServerRunContext,
  input: typeof OutputSchema.Type
): Promise<{ readonly result: string; readonly preview: string }> => {
  const missing = () =>
    toolRefusal(
      "This reference is not an available command output from this run. Check the original result. Do not repeat a write to recover its output.",
      "Command output unavailable"
    )
  const observed = run.observations.observed(observedKey.commandOutput(input.ref))
  if (observed === undefined) throw missing()
  const sessionId = run.sessionId
  const ref = await outputs.resolve({ sessionId, ref: input.ref })
  if (ref !== observed) throw missing()
  const text = await outputs.read({ sessionId, ref }).catch(() => {
    throw missing()
  })
  const bounds = { maxBytes: 32 * 1024, maxLines: 400 }
  if (input.grep !== undefined) {
    const selected = selectText(text, input)
    const content = truncateToolResult(selected.text, bounds)
    return {
      result:
        content === selected.text
          ? content
          : `${content}\nNarrow the search or reduce grep_context to see more.`,
      preview: `${selected.matches} matching lines`
    }
  }
  const page = readTextPage(text, { ...input, format: "numbered" })
  const content = truncateToolResult(page.content, bounds)
  const note =
    content === page.content
      ? page.notice
      : "Page cut to fit. Request fewer lines or use grep on the original reference."
  return {
    result: [content, note].filter(Boolean).join("\n"),
    preview: `Read ${page.shown} of ${page.total} lines`
  }
}
