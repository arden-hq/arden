import type { Dir } from "node:fs"
import { opendir } from "node:fs/promises"
import { basename } from "node:path"
import { textBefore } from "../lib/text.js"
import {
  ASSIGNMENT,
  hasShellExpansion,
  parseCommandSegments,
  unquotedGlobWords
} from "./shell-parse.js"
import {
  COMMAND,
  isSubshellMark,
  NULL_DEVICE,
  OPTION,
  SEGMENT_READING,
  SHELL_CHARACTER,
  SHELL_FRAME,
  type Command,
  type Option,
  type ShellCharacter
} from "./shell-words.js"

const words = (text: string): ReadonlySet<string> => new Set(text.split(" "))

const READ_ONLY = words(
  "awk basename cat cut date df diff dirname du echo false fd file find grep head id jq less ls md5 md5sum more printf pwd readlink realpath rg sha1sum sha256sum shasum sort stat tail tr tree true type uname uniq wc which whoami yq"
)

const READ_ONLY_SUBCOMMANDS: Readonly<Record<string, ReadonlySet<string>>> = {
  git: words("blame branch describe diff log ls-files remote rev-parse show status"),
  gh: words("issue pr repo run"),
  npm: words("ls list view info outdated why"),
  pnpm: words("ls list view info outdated why"),
  yarn: words("list info why"),
  bun: words("pm"),
  cargo: words("metadata tree"),
  docker: words("images inspect logs ps"),
  kubectl: words("describe get logs")
}

const MUTATING_VERBS: Readonly<Record<string, ReadonlySet<string>>> = {
  "git branch": words(
    "-d -D -m -M -f --delete --move --force --set-upstream-to -u --unset-upstream --edit-description"
  ),
  "git remote": words("add remove rm rename set-url set-head set-branches prune update"),
  "gh pr": words("create merge close reopen edit review comment ready checkout lock unlock"),
  "gh issue": words(
    "create close reopen edit comment delete transfer pin unpin lock unlock develop"
  ),
  "gh repo": words(
    "create delete edit fork clone rename archive unarchive sync set-default deploy-key"
  ),
  "gh run": words("cancel delete rerun download watch"),
  "bun pm": words("cache trust untrusted")
}

const UNSAFE_FLAGS: Readonly<Record<string, ReadonlyArray<string>>> = {
  find: "-delete -exec -execdir -ok -okdir -fprint -fprint0 -fprintf -fls".split(" "),
  fd: ["-x", "--exec", "-X", "--exec-batch"],
  rg: ["--pre", "--pre-glob"],
  grep: ["--pre"],
  awk: ["-f", "-i"],
  jq: ["--rawfile", "--slurpfile", "-f", "--from-file"],
  yq: ["-i", "--inplace"],
  sort: ["-o", "--output"],
  date: ["--set"],
  git: ["-c", "--exec-path", "-C"],
  gh: ["--exec"]
}

const SED_SAFE_LONG = words(
  "--quiet --silent --regexp-extended --posix --null-data --unbuffered --debug --sandbox"
)
const SED_SAFE_SHORT = words("n E r z u")
const SCRIPT_SEPARATORS: ReadonlySet<string> = new Set<ShellCharacter>([
  SHELL_CHARACTER.semicolon,
  SHELL_CHARACTER.newline
])
const SED_REGEX_BODY = String.raw`(?:[^/\\\[\n]|\\[^\n])*`
const SED_ADDRESS = String.raw`(?:\d+(?:~\d+)?|\$|\/${SED_REGEX_BODY}\/I?)`
const SED_RANGE_END = String.raw`(?:${SED_ADDRESS}|[+~]\d+)`
const SED_SUBSTITUTE = ["/", "|", "#", ",", ":", "@"]
  .map((delimiter) => {
    const d = delimiter === SHELL_CHARACTER.pipe ? String.raw`\|` : delimiter
    const body = String.raw`(?:[^${d}\\\[\n]|\\[^\n])*`
    return String.raw`s${d}${body}${d}${body}${d}[gpiI0-9]*`
  })
  .join("|")
const SED_COMMAND = new RegExp(
  String.raw`^\s*(?:${SED_ADDRESS}(?:\s*,\s*${SED_RANGE_END})?\s*)?(?:!\s*)?(?:(?:[pP=dDnN]|[qQ]\d*|l\d*)|${SED_SUBSTITUTE})\s*`
)

const sedScripts = (args: ReadonlyArray<string>): ReadonlyArray<string> | undefined => {
  const scripts: string[] = []
  let options = true
  let bare = false
  for (let index = 0; index < args.length; index += 1) {
    const token = args[index] ?? ""
    if (options && token === OPTION.end) {
      options = false
      continue
    }
    if (options && token.startsWith("--")) {
      if (SED_SAFE_LONG.has(token)) continue
      if (token === "--expression" || token === "--line-length") {
        const value = args[(index += 1)]
        if (value === undefined) return undefined
        if (token === "--expression") scripts.push(value)
        else if (!/^\d+$/.test(value)) return undefined
        continue
      }
      if (token.startsWith("--expression=")) {
        scripts.push(token.slice("--expression=".length))
        continue
      }
      if (/^--line-length=\d+$/.test(token)) continue
      return undefined
    }
    if (options && token.startsWith("-") && token.length > 1) {
      let at = 1
      while (at < token.length && SED_SAFE_SHORT.has(token[at] ?? "")) at += 1
      if (at === token.length) continue
      const letter = token[at]
      if (letter !== "e" && letter !== "l") return undefined
      const rest = token.slice(at + 1)
      const value = rest !== "" ? rest : args[(index += 1)]
      if (value === undefined) return undefined
      if (letter === "e") scripts.push(value)
      else if (!/^\d+$/.test(value)) return undefined
      continue
    }
    if (scripts.length === 0 && !bare) {
      scripts.push(token)
      bare = true
    }
  }
  return scripts.length === 0 ? undefined : scripts
}

const safeSedScript = (script: string): boolean => {
  if (script.length > 4_000) return false
  let rest = script
  for (;;) {
    const match = SED_COMMAND.exec(rest)
    if (match === null) return false
    rest = rest.slice(match[0].length)
    if (rest === "") return true
    if (!SCRIPT_SEPARATORS.has(rest[0] ?? "")) return false
    rest = rest.slice(1)
    if (rest.trim() === "") return true
  }
}

const sedReadsOnly = (args: ReadonlyArray<string>): boolean => {
  const scripts = sedScripts(args)
  return scripts !== undefined && scripts.every(safeSedScript)
}

export type FlagNamedFileCache = Map<string, Promise<boolean>>

export interface GlobCheckOptions {
  readonly cache?: FlagNamedFileCache | undefined
}

const holdsFlagNamedFileUncached = async (cwd: string): Promise<boolean> => {
  let dir: Dir | undefined
  try {
    dir = await opendir(cwd)
    for (;;) {
      const entry = await dir.read()
      if (entry === null) return false
      if (entry.name.startsWith("-")) return true
    }
  } catch {
    return true
  } finally {
    await dir?.close().catch(() => undefined)
  }
}

const holdsFlagNamedFile = (cwd: string, cache: FlagNamedFileCache): Promise<boolean> => {
  const existing = cache.get(cwd)
  if (existing !== undefined) return existing
  const pending = holdsFlagNamedFileUncached(cwd)
  cache.set(cwd, pending)
  return pending
}

const globsIntoFlag = async (
  segment: ReadonlyArray<string>,
  cwd: string,
  cache: FlagNamedFileCache
): Promise<boolean> => {
  for (const at of unquotedGlobWords(segment)) {
    if (/^[-*?[\\]/.test(segment[at] ?? "")) return holdsFlagNamedFile(cwd, cache)
  }
  return false
}

const FOLDER_CHANGERS: ReadonlySet<string> = new Set<Command>([
  COMMAND.cd,
  COMMAND.pushd,
  COMMAND.popd
])

const changesFolder = (segment: ReadonlyArray<string>): boolean => {
  const command = segment.find((word) => !SHELL_FRAME.has(word))
  return command !== undefined && FOLDER_CHANGERS.has(command)
}

const hasGlob = (segment: ReadonlyArray<string>): boolean => unquotedGlobWords(segment).size > 0

const flagName = (token: string): string =>
  token.startsWith("--") ? textBefore(token, "=") : token

const hasUnsafeFlag = (name: string, args: ReadonlyArray<string>): boolean => {
  const unsafe = UNSAFE_FLAGS[name]
  if (unsafe === undefined) return false
  return args.some(
    (token) =>
      unsafe.includes(flagName(token)) ||
      (name === COMMAND.sort && /^-[a-zA-Z]*o/.test(token)) ||
      (name === COMMAND.date && (/^-[a-zA-Z]*s/.test(token) || flagName(token) === OPTION.set)) ||
      (name === COMMAND.git && flagName(token) === OPTION.output)
  )
}

const ENV_CLEARS: ReadonlySet<string> = new Set<Option>([
  OPTION.ignoreEnvironmentShort,
  OPTION.ignoreEnvironment
])

const envReadsOnly = (args: ReadonlyArray<string>): boolean => {
  const command = args.findIndex((arg) => !ENV_CLEARS.has(arg) && !ASSIGNMENT.test(arg))
  if (command === -1) return true
  return !(args[command] ?? "").startsWith("-") && isReadOnlySegment(args.slice(command))
}

const isReadOnlySegment = (segment: ReadonlyArray<string>): boolean => {
  const executable = segment[0]
  if (executable === undefined) return false
  const name = basename(executable).toLowerCase()
  const args = segment.slice(1)
  if (name === COMMAND.env) return envReadsOnly(args)
  if (name === COMMAND.sed) return sedReadsOnly(args)
  if (hasUnsafeFlag(name, args)) return false
  if (name === COMMAND.awk && args.some((token) => /system\s*\(|\|\s*"|>\s*"/.test(token)))
    return false
  if (READ_ONLY.has(name)) return true
  const subcommands = READ_ONLY_SUBCOMMANDS[name]
  if (subcommands === undefined) return false
  const verb = args.find((token) => !token.startsWith("-"))
  if (verb === undefined || !subcommands.has(verb)) return false
  const mutating = MUTATING_VERBS[`${name} ${verb}`]
  if (mutating === undefined) return true
  return !args.slice(args.indexOf(verb) + 1).some((token) => mutating.has(flagName(token)))
}

export const isReadOnlyCommand = async (
  segments: ReadonlyArray<ReadonlyArray<string>> | undefined,
  cwd: string,
  options: GlobCheckOptions = {}
): Promise<boolean> => {
  if (segments === undefined || segments.length === 0) return false
  const cache = options.cache ?? new Map<string, Promise<boolean>>()
  for (const segment of segments) {
    if (!isReadOnlySegment(segment)) return false
    if (await globsIntoFlag(segment, cwd, cache)) return false
  }
  return true
}

export const commandReadsOnly = (
  command: string,
  cwd: string,
  options: GlobCheckOptions = {}
): Promise<boolean> => isReadOnlyCommand(parseCommandSegments(command), cwd, options)

const GH_AUTH_READS = words("status")
const GH_RELEASE_READS = words("list view")
const firstWord = (rest: ReadonlyArray<string>): string =>
  rest.find((token) => !token.startsWith("-")) ?? ""

const ghApiMethod = (rest: ReadonlyArray<string>): string | undefined => {
  let method: string | undefined
  rest.forEach((token, index) => {
    if (token === OPTION.methodShort || token === OPTION.method) method = rest[index + 1]
    else if (token.startsWith(`${OPTION.method}=`)) method = token.slice(OPTION.method.length + 1)
    else if (/^-X./.test(token)) method = token.slice(2).replace(/^=/, "")
  })
  return method?.toUpperCase()
}

const GH_NETWORK_READS: Readonly<Record<string, (rest: ReadonlyArray<string>) => boolean>> = {
  api: (rest) => {
    const method = ghApiMethod(rest)
    if (method !== undefined) return method === "GET"
    return !rest.some((token) => /^-[fF]/.test(token) || /^--(field|raw-field|input)\b/.test(token))
  },
  auth: (rest) => GH_AUTH_READS.has(firstWord(rest)),
  release: (rest) => GH_RELEASE_READS.has(firstWord(rest)),
  search: () => true,
  status: () => true
}

const CURL_READ_FLAGS = words(
  "--silent --show-error --location --fail --fail-with-body --include --head --insecure --compressed --get --globoff --http1.1 --http2 --no-progress-meter --verbose"
)
const CURL_READ_VALUE_FLAGS = words(
  "-H --header -A --user-agent -e --referer -m --max-time --connect-timeout --retry -w --write-out -u --user -b --cookie"
)
const CURL_READ_SHORT = /^-[sSLfiIkvG]+$/

const curlReadsOnly = (args: ReadonlyArray<string>): boolean => {
  for (let index = 0; index < args.length; index += 1) {
    const token = args[index] ?? ""
    if (!token.startsWith("-")) continue
    if (CURL_READ_FLAGS.has(token) || CURL_READ_SHORT.test(token)) continue
    if (CURL_READ_VALUE_FLAGS.has(flagName(token))) {
      if (!token.includes("=") && !/^-[HAemwub]./.test(token)) index += 1
      continue
    }
    if (/^-[HAemwub]./.test(token)) continue
    return false
  }
  return true
}

const isNetworkReadSegment = (name: string, args: ReadonlyArray<string>): boolean => {
  if (name === COMMAND.curl) return curlReadsOnly(args)
  if (name !== COMMAND.gh || hasUnsafeFlag(name, args)) return false
  const at = args.findIndex((token) => !token.startsWith("-"))
  const read = at === -1 ? undefined : GH_NETWORK_READS[args[at] ?? ""]
  return read !== undefined && read(args.slice(at + 1))
}

const SHELL_ONLY = words("done fi set cd export true :")
const STDOUT_ONLY = words("base64 column comm expand fold nl od paste seq sleep test [")

const changesNothingSegment = (segment: ReadonlyArray<string>): boolean => {
  let rest = segment
  while (rest[0] !== undefined && SHELL_FRAME.has(rest[0])) rest = rest.slice(1)
  const [first] = rest
  if (first === undefined || isSubshellMark(first)) return true
  if (rest.some((token, index) => token.startsWith(">") && rest[index + 1] !== NULL_DEVICE))
    return false
  const bare = rest.filter(
    (token, index) => !(token.startsWith(">") || rest[index - 1]?.startsWith(">"))
  )
  const name = basename(first).toLowerCase()
  if (name === COMMAND.for) return bare.includes("in")
  if (SHELL_ONLY.has(first)) return true
  if (STDOUT_ONLY.has(name))
    return !(name === COMMAND.base64 && bare.some((token) => /^(-o|--output)/.test(token)))
  return isReadOnlySegment(bare) || isNetworkReadSegment(name, bare.slice(1))
}

const everyChangesNothing = async (
  segments: ReadonlyArray<ReadonlyArray<string>>,
  cwd: string,
  cache: FlagNamedFileCache
): Promise<boolean> => {
  if (segments.length === 0) return false
  if (segments.some(changesFolder) && segments.some(hasGlob)) return false
  for (const segment of segments) {
    if (hasShellExpansion(segment) || !changesNothingSegment(segment)) return false
    if (await globsIntoFlag(segment, cwd, cache)) return false
  }
  return true
}

export const changesNothing = (
  command: string,
  cwd: string,
  options: GlobCheckOptions = {}
): Promise<boolean> => {
  const cache = options.cache ?? new Map<string, Promise<boolean>>()
  const exact = parseCommandSegments(command)
  if (exact !== undefined) return everyChangesNothing(exact, cwd, cache)
  const segments = parseCommandSegments(command, { reading: SEGMENT_READING.loose })
  return segments === undefined ? Promise.resolve(false) : everyChangesNothing(segments, cwd, cache)
}
