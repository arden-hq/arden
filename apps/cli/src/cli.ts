import type { ApprovalMode } from "@arden-hq/protocol/permissions"
import { errorMessage } from "@arden-hq/std/errors"
import {
  timeoutMilliseconds,
  UsageError,
  valueAfter,
  type ApprovalHandling,
  type CliDependencies,
  type CliOutputFormat
} from "./command.js"
import { loginCommand, type LoginAction } from "./login.js"
import { invalidInputReceipt } from "./run-receipt.js"
import {
  modelsCommand,
  runCommand,
  sessionsCommand,
  waitCommand,
  type ModelsOptions,
  type RunOptions,
  type SessionsOptions,
  type SessionTarget,
  type WaitOptions
} from "./run.js"
import {
  execCommand,
  promptCommand,
  serveCommand,
  type ExecOptions,
  type ServeOptions
} from "./serve.js"

export type {
  CliOutputFormat,
  CommandReceiptError,
  CommandReceiptV1,
  DeclinedRequest
} from "./run-receipt.js"

type ParsedCommand =
  | { readonly kind: "help" }
  | { readonly kind: "run"; readonly options: RunOptions }
  | { readonly kind: "wait"; readonly options: WaitOptions }
  | { readonly kind: "sessions"; readonly options: SessionsOptions }
  | { readonly kind: "models"; readonly options: ModelsOptions }
  | { readonly kind: "serve"; readonly options: ServeOptions }
  | { readonly kind: "exec"; readonly options: ExecOptions }
  | { readonly kind: "prompt"; readonly options: RunOptions }
  | { readonly kind: "login"; readonly action: LoginAction }

const MODE_BY_NAME = {
  "read-only": "read_only",
  ask: "ask",
  auto: "safe",
  "never-ask": "allow"
} as const satisfies Record<string, ApprovalMode>

const MODE_NAMES = Object.keys(MODE_BY_NAME)
const DEFAULT_MODE_NAME: keyof typeof MODE_BY_NAME = "auto"

const HELP = `Usage:
  arden <prompt> [options]
  arden login [--status]
  arden logout
  arden run [prompt] [options]
  arden wait <run-id> [options]
  arden sessions [options]
  arden models [options]
  arden serve [--config <file>] [--verbose]
  arden exec [--config <file>] [prompt] [options]

arden <prompt> sends the prompt to Arden (arden run). When the Arden app is
installed but not running, it starts it in the background first, so the
prompt sees your accounts and chats. Without the app it runs on a server of
its own for this one prompt (arden exec). It takes the run options below.

login signs in with ChatGPT in the browser and keeps the sign-in in
~/.arden-cli; serve and exec use it. --status says whether you are signed in.
logout forgets it.

run, wait, sessions and models talk to --url / ARDEN_URL, else ARDEN_DIR=<data
folder>, else the running Arden app, else a running arden serve with the
default settings, else the installed Arden app started in the background. Chats started there appear in
Arden like any other. serve and exec start a server of their own from a
settings file, with its own data folder and model provider. Without --config
they use ~/.arden-cli/settings.json and write it on first use.

Run options:
  --session <id>          Send to this chat
  --continue              Send to the most recently active chat
  --fork <id>             Send to a copy of this chat; the original stays as it was
  --space <name|id>        Start the new chat in this Space
  --model <id>            Start the new chat on this model (arden models lists them)
  --image <path>          Attach a .png or .jpg image (repeatable)
  --output-schema <file>  A JSON Schema the final answer must match; json
                          output carries the parsed answer as result.data
  --mode <mode>           ${MODE_NAMES.join(", ")} (default: ${DEFAULT_MODE_NAME}), as in
                          the app: Read only, Ask every time, Auto (the Guardian
                          decides and asks when unsure), Never ask
  --no-wait-approval      Decline what needs approval instead of asking here
                          or waiting for someone to answer it in Arden
  --detach                Print the run id and exit; the Run goes on in Arden
  --output <format>       text, json, or jsonl (default: text)
  --timeout <seconds>     Cancel the Run if it takes longer
  --url <url>             Arden server URL (or ARDEN_URL)

  A prompt argument plus piped stdin sends both: stdin follows in a <stdin> block.

Wait options:
  --no-wait-approval, --output, --timeout, --url as above. Ctrl-C and
  --timeout stop waiting; the Run goes on.

Serve:
  --config <file>         The settings file (default ~/.arden-cli/settings.json).
                          Prints where it runs, then runs until Ctrl-C or
                          SIGTERM. Its log goes to server.log in its data
                          folder. arden run finds it on the default settings;
                          for another data folder, ARDEN_DIR=<it> arden run ...
  --verbose               Stream the server's log here instead, and print its
                          JSON ready line

  A settings file names its data folder and model provider, for example a
  local llama.cpp server, which needs no key:
    { "dataDirectory": "/abs/data",
      "provider": { "kind": "chat-completions", "baseUrl": "http://127.0.0.1:8080/v1" } }
  OpenRouter names the variable that holds its key, and the model:
    "provider": { "kind": "chat-completions", "baseUrl": "https://openrouter.ai/api/v1",
                  "apiKeyEnv": "OPENROUTER_API_KEY" }, "model": "openai/gpt-6-luna"
  Without a provider the server uses this machine's ChatGPT sign-in (arden login,
  else codex login).
  A settings mistake, a provider that does not answer, or an unset key
  variable stops the start with exit status 2 and the reason.

Exec options:
  --config <file>         The settings file; the server stops after the Run
  --server-log <file>     Keep the server's log lines in this file
  The Run options above except --url and --detach. --session and --continue
  reach earlier chats of the same data folder.

Models options:
  --output <format>       text or json (default: text)
  --url <url>             Arden server URL (or ARDEN_URL)

Sessions options:
  --limit <n>             How many chats (default: 20)
  --output <format>       text or json (default: text)
  --url <url>             Arden server URL (or ARDEN_URL)

Exit status:
  0 completed (or submitted with --detach)   1 failed or cancelled
  2 invalid input   124 timed out   130 interrupted
  json/jsonl print one command_receipt; its status is completed, submitted,
  failed, cancelled, interrupted, or timed_out.`

const FLAGS = new Set(["--continue", "--detach", "--no-wait-approval", "--status", "--verbose"])
const COMMANDS = new Set(["run", "wait", "sessions", "models", "serve", "exec", "login", "logout"])
const RUN_OPTIONS = new Set([
  "--url",
  "--session",
  "--continue",
  "--fork",
  "--space",
  "--model",
  "--image",
  "--output-schema",
  "--mode",
  "--no-wait-approval",
  "--detach",
  "--output",
  "--timeout"
])
const EXEC_OPTIONS = new Set([
  ...[...RUN_OPTIONS].filter((name) => name !== "--url" && name !== "--detach"),
  "--config",
  "--server-log"
])

interface ParsedArgs {
  readonly positionals: ReadonlyArray<string>
  readonly flags: ReadonlySet<string>
  readonly values: ReadonlyMap<string, ReadonlyArray<string>>
}

const splitArgs = (
  args: ReadonlyArray<string>,
  allowed: ReadonlySet<string>
): ParsedArgs | undefined => {
  const positionals: Array<string> = []
  const flags = new Set<string>()
  const values = new Map<string, Array<string>>()
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index]
    if (argument === undefined) break
    if (argument === "-h" || argument === "--help") return undefined
    if (argument === "--") {
      positionals.push(...args.slice(index + 1))
      break
    }
    if (!argument.startsWith("--")) {
      positionals.push(argument)
      continue
    }
    const equals = argument.indexOf("=")
    const name = equals === -1 ? argument : argument.slice(0, equals)
    if (!allowed.has(name)) throw new UsageError(`Unknown option: ${name}`)
    if (FLAGS.has(name)) {
      if (equals !== -1) throw new UsageError(`${name} takes no value`)
      flags.add(name)
      continue
    }
    const parsed = valueAfter(
      args,
      index,
      name,
      equals === -1 ? undefined : argument.slice(equals + 1)
    )
    index = parsed.nextIndex
    values.set(name, [...(values.get(name) ?? []), parsed.value])
  }
  return { positionals, flags, values }
}

const single = (parsed: ParsedArgs, name: string): string | undefined => {
  const given = parsed.values.get(name)
  if (given === undefined) return undefined
  if (given.length > 1) throw new UsageError(`${name} is given more than once`)
  return given[0]
}

const noPositionals = (parsed: ParsedArgs): void => {
  if (parsed.positionals[0] !== undefined)
    throw new UsageError(`Unexpected argument: ${parsed.positionals[0]}`)
}

const outputFormat = (value: string): CliOutputFormat => {
  if (value === "text" || value === "json" || value === "jsonl") return value
  throw new UsageError("--output must be text, json, or jsonl")
}

const listOutput = (parsed: ParsedArgs): "text" | "json" => {
  const output = single(parsed, "--output") ?? "text"
  if (output !== "text" && output !== "json") throw new UsageError("--output must be text or json")
  return output
}

const approvalMode = (value: string | undefined): ApprovalMode => {
  const name = value ?? DEFAULT_MODE_NAME
  if (name in MODE_BY_NAME) return MODE_BY_NAME[name as keyof typeof MODE_BY_NAME]
  throw new UsageError(`--mode must be ${MODE_NAMES.join(", ")}`)
}

const approvalHandling = (parsed: ParsedArgs): ApprovalHandling =>
  parsed.flags.has("--no-wait-approval") ? "decline" : "wait"

const sessionTarget = (parsed: ParsedArgs): SessionTarget => {
  const sessionId = single(parsed, "--session")
  const forkId = single(parsed, "--fork")
  const latest = parsed.flags.has("--continue")
  const chosen = [sessionId !== undefined, forkId !== undefined, latest].filter(Boolean).length
  if (chosen > 1) throw new UsageError("Use only one of --session, --continue, and --fork")
  const space = single(parsed, "--space")
  const model = single(parsed, "--model")
  if (chosen === 1 && (space !== undefined || model !== undefined))
    throw new UsageError(
      "--space and --model start a new chat; drop --session, --continue, or --fork"
    )
  if (sessionId !== undefined) return { kind: "existing", sessionId }
  if (forkId !== undefined) return { kind: "fork", sessionId: forkId }
  return latest ? { kind: "latest" } : { kind: "new", space, model }
}

const runOptionsOf = (parsed: ParsedArgs): RunOptions => {
  const output = outputFormat(single(parsed, "--output") ?? "text")
  const timeout = single(parsed, "--timeout")
  const detach = parsed.flags.has("--detach")
  if (detach && timeout !== undefined)
    throw new UsageError("--detach does not wait, so it takes no --timeout")
  if (detach && parsed.flags.has("--no-wait-approval"))
    throw new UsageError("--detach leaves approvals to Arden; drop --no-wait-approval")
  return {
    promptArgument: parsed.positionals.length === 0 ? undefined : parsed.positionals.join(" "),
    urlArgument: single(parsed, "--url"),
    target: sessionTarget(parsed),
    imagePaths: parsed.values.get("--image") ?? [],
    outputSchemaPath: single(parsed, "--output-schema"),
    approvalMode: approvalMode(single(parsed, "--mode")),
    approvals: approvalHandling(parsed),
    output,
    timeoutMs: timeout === undefined ? undefined : timeoutMilliseconds(timeout),
    detach
  }
}

const parseArgs = (args: ReadonlyArray<string>): ParsedCommand => {
  const [command, ...rest] = args
  if (command === undefined || command === "-h" || command === "--help") return { kind: "help" }
  switch (command) {
    case "run": {
      const parsed = splitArgs(rest, RUN_OPTIONS)
      return parsed === undefined
        ? { kind: "help" }
        : { kind: "run", options: runOptionsOf(parsed) }
    }
    case "wait": {
      const parsed = splitArgs(
        rest,
        new Set(["--url", "--no-wait-approval", "--output", "--timeout"])
      )
      if (parsed === undefined) return { kind: "help" }
      const [runId, ...extra] = parsed.positionals
      if (runId === undefined) throw new UsageError("wait requires a run id")
      if (extra.length > 0) throw new UsageError(`Unexpected argument: ${extra[0]}`)
      const timeout = single(parsed, "--timeout")
      return {
        kind: "wait",
        options: {
          runId,
          urlArgument: single(parsed, "--url"),
          approvals: approvalHandling(parsed),
          output: outputFormat(single(parsed, "--output") ?? "text"),
          timeoutMs: timeout === undefined ? undefined : timeoutMilliseconds(timeout)
        }
      }
    }
    case "sessions": {
      const parsed = splitArgs(rest, new Set(["--url", "--limit", "--output"]))
      if (parsed === undefined) return { kind: "help" }
      noPositionals(parsed)
      const limit = single(parsed, "--limit")
      const count = limit === undefined ? 20 : Number(limit)
      if (!Number.isSafeInteger(count) || count < 1)
        throw new UsageError("--limit must be a positive integer")
      return {
        kind: "sessions",
        options: { urlArgument: single(parsed, "--url"), limit: count, output: listOutput(parsed) }
      }
    }
    case "models": {
      const parsed = splitArgs(rest, new Set(["--url", "--output"]))
      if (parsed === undefined) return { kind: "help" }
      noPositionals(parsed)
      return {
        kind: "models",
        options: { urlArgument: single(parsed, "--url"), output: listOutput(parsed) }
      }
    }
    case "serve": {
      const parsed = splitArgs(rest, new Set(["--config", "--verbose"]))
      if (parsed === undefined) return { kind: "help" }
      noPositionals(parsed)
      return {
        kind: "serve",
        options: { config: single(parsed, "--config"), verbose: parsed.flags.has("--verbose") }
      }
    }
    case "exec": {
      const parsed = splitArgs(rest, EXEC_OPTIONS)
      if (parsed === undefined) return { kind: "help" }
      return {
        kind: "exec",
        options: {
          config: single(parsed, "--config"),
          logFile: single(parsed, "--server-log"),
          run: runOptionsOf(parsed)
        }
      }
    }
    case "login": {
      const parsed = splitArgs(rest, new Set(["--status"]))
      if (parsed === undefined) return { kind: "help" }
      noPositionals(parsed)
      return { kind: "login", action: parsed.flags.has("--status") ? "status" : "sign_in" }
    }
    case "logout": {
      const parsed = splitArgs(rest, new Set())
      if (parsed === undefined) return { kind: "help" }
      noPositionals(parsed)
      return { kind: "login", action: "sign_out" }
    }
    default: {
      const parsed = splitArgs(args, RUN_OPTIONS)
      return parsed === undefined
        ? { kind: "help" }
        : { kind: "prompt", options: runOptionsOf(parsed) }
    }
  }
}

const machineOutputFromArgs = (
  args: ReadonlyArray<string>
): { readonly command: "run" | "wait"; readonly output: "json" | "jsonl" } | undefined => {
  const first = args[0]
  let command: "run" | "wait" | undefined
  if (first === "wait") command = "wait"
  else if (first === "run" || first === "exec" || first === undefined || !COMMANDS.has(first))
    command = "run"
  if (command === undefined) return undefined
  let output: string | undefined
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index]
    if (argument === undefined || argument === "--") break
    if (argument === "--output") output = args[index + 1]
    else if (argument.startsWith("--output=")) output = argument.slice("--output=".length)
  }
  return output === "json" || output === "jsonl" ? { command, output } : undefined
}

export const runCli = async (
  args: ReadonlyArray<string>,
  dependencies: CliDependencies
): Promise<number> => {
  let command: ParsedCommand
  try {
    command = parseArgs(args)
  } catch (cause) {
    const machine = machineOutputFromArgs(args)
    if (machine !== undefined) {
      dependencies.writeStdout(
        `${JSON.stringify(invalidInputReceipt(machine.command, errorMessage(cause)))}\n`
      )
      return 2
    }
    dependencies.writeStderr(`arden: ${errorMessage(cause)}\nTry 'arden --help'.\n`)
    return 2
  }
  switch (command.kind) {
    case "help":
      dependencies.writeStdout(HELP)
      return 0
    case "run":
      return runCommand(command.options, dependencies)
    case "wait":
      return waitCommand(command.options, dependencies)
    case "sessions":
      return sessionsCommand(command.options, dependencies)
    case "models":
      return modelsCommand(command.options, dependencies)
    case "serve":
      return serveCommand(command.options, dependencies)
    case "exec":
      return execCommand(command.options, dependencies)
    case "prompt":
      return promptCommand(command.options, dependencies)
    case "login":
      return loginCommand(command.action, dependencies)
  }
}
