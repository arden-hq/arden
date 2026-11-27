import { COMPUTER_INSTALLATION, type ComputerSetup } from "@arden-hq/protocol/computer"
import { errorMessage } from "@arden-hq/std/errors"
import { PLATFORM } from "@arden-hq/std/process"
import { sleep } from "@arden-hq/std/sleep"
import { Effect, Schema } from "effect"
import { execFile } from "node:child_process"
import {
  access,
  copyFile,
  mkdir,
  mkdtemp,
  readdir,
  rename,
  rm,
  statfs,
  writeFile
} from "node:fs/promises"
import { join } from "node:path"
import { promisify } from "node:util"
import { lock } from "proper-lockfile"
import { downloadFile, type DownloadFile } from "../lib/download.js"

const execute = promisify(execFile)
const decodeManifest = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Struct({ binary_version: Schema.String }))
)

export const CUA_RELEASE = {
  version: "0.36.0",
  directory: "cua-driver-rs-0.36.0-darwin-universal",
  expandedBytes: 232_778_541,
  artifact: {
    path: "cua-driver-rs-0.36.0-darwin-universal.tar.gz",
    url: "https://github.com/trycua/cua/releases/download/cua-driver-rs-v0.36.0/cua-driver-rs-0.36.0-darwin-universal.tar.gz",
    bytes: 83_308_248,
    sha256: "2a83cf9c3a2fa7ae27f3fe62e426aeca5acf76511bb14dd64d10ccb2de6aecae"
  } satisfies DownloadFile
} as const

const exists = (path: string): Promise<boolean> =>
  access(path).then(
    () => true,
    () => false
  )
const driverApp = (root: string): string => join(root, "CuaDriver.app")
const backupApp = (root: string): string => join(root, "CuaDriver.previous.app")
const rmTree = (path: string): Promise<void> => rm(path, { recursive: true, force: true })

const cuaAppIsRunning = async (app: string): Promise<boolean> => {
  const { stdout } = await execute("/bin/ps", ["-ax", "-o", "comm="], { timeout: 5000 })
  return stdout.split("\n").some((line) => line.trim().startsWith(`${app}/Contents/MacOS/`))
}

export async function verifyCuaApp({
  app,
  signal
}: {
  readonly app: string
  readonly signal: AbortSignal
}): Promise<string> {
  await execute("/usr/bin/codesign", ["--verify", "--deep", "--strict", app], {
    signal,
    timeout: 10_000
  })
  const signature = await execute("/usr/bin/codesign", ["-dv", app], { signal, timeout: 10_000 })
  if (
    !signature.stderr.includes("Identifier=com.trycua.driver\n") ||
    !["4YEC26S9KF", "YCK386LBJ7"].some((team) =>
      signature.stderr.includes(`TeamIdentifier=${team}\n`)
    )
  ) {
    throw new Error("Cua Driver signing identity does not match the supported release")
  }
  await execute("/usr/sbin/spctl", ["--assess", "--type", "execute", app], {
    signal,
    timeout: 30_000
  })
  const manifest = await execute(join(app, "Contents/MacOS/cua-driver"), ["manifest"], {
    signal,
    timeout: 10_000,
    maxBuffer: 2 * 1024 * 1024
  })
  return decodeManifest(manifest.stdout).binary_version
}

const recoverCuaApp = async (
  root: string,
  verify: (app: string) => Promise<void>
): Promise<void> => {
  const app = driverApp(root)
  const backup = backupApp(root)
  if (!(await exists(backup))) return
  if (
    (await exists(app)) &&
    (await verify(app).then(
      () => true,
      () => false
    ))
  ) {
    await rmTree(backup)
    return
  }
  await verify(backup)
  await rmTree(app)
  await rename(backup, app)
}

const promoteCuaApp = async (
  root: string,
  stagedApp: string,
  verify: (app: string) => Promise<void>
): Promise<void> => {
  const app = driverApp(root)
  const backup = backupApp(root)
  if (await exists(backup)) throw new Error("A previous Cua installation needs recovery")
  const previous = await exists(app)
  if (previous) await rename(app, backup)
  try {
    await rename(stagedApp, app)
    await verify(app)
  } catch (cause) {
    await rmTree(app)
    if (previous) await rename(backup, app)
    throw cause
  }
  await rmTree(backup)
}

const stageCuaApp = async (
  root: string,
  archive: string,
  signal: AbortSignal
): Promise<{ readonly app: string; readonly directory: string }> => {
  await mkdir(root, { recursive: true, mode: 0o700 })
  const directory = await mkdtemp(join(root, ".staging-"))
  try {
    const entries = await execute("/usr/bin/tar", ["-tzf", archive], {
      signal,
      timeout: 30_000,
      maxBuffer: 4 * 1024 * 1024
    })
    if (
      !entries.stdout
        .trim()
        .split("\n")
        .every(
          (entry) =>
            (entry === CUA_RELEASE.directory || entry.startsWith(`${CUA_RELEASE.directory}/`)) &&
            !entry.split("/").includes("..")
        )
    ) {
      throw new Error("Cua archive contains an unexpected installation path")
    }
    await execute(
      "/usr/bin/tar",
      [
        "-xzf",
        archive,
        "--no-same-owner",
        "--no-same-permissions",
        "--safe-writes",
        "-C",
        directory
      ],
      { signal, timeout: 30_000 }
    )
    const app = join(directory, CUA_RELEASE.directory, "CuaDriver.app")
    if ((await verifyCuaApp({ app, signal })) !== CUA_RELEASE.version)
      throw new Error("Cua archive has an unexpected driver version")
    return { app, directory }
  } catch (cause) {
    await rmTree(directory)
    throw cause
  }
}

export class CuaSetup {
  #installation: ComputerSetup["installation"] = { kind: "disabled" }
  #operation: Promise<void> | undefined
  #controller: AbortController | undefined
  #available = false
  #closed = false

  constructor(
    readonly options: {
      readonly root: string
      readonly maintain: (operation: () => Promise<void>) => Promise<boolean>
    }
  ) {
    if (process.platform !== PLATFORM.darwin)
      this.#installation = { kind: COMPUTER_INSTALLATION.unsupported }
  }

  status(): ComputerSetup {
    return {
      version: CUA_RELEASE.version,
      installation: this.#installation,
      permissions: { kind: "idle" }
    }
  }

  async initialize(): Promise<void> {
    if (this.#installation.kind === COMPUTER_INSTALLATION.unsupported) return
    this.#installation = { kind: "verifying" }
    if ((await exists(join(this.options.root, "enabled"))) && !this.#closed) await this.start()
    else if (this.#operation === undefined) this.#installation = { kind: "disabled" }
  }

  async start(): Promise<ComputerSetup> {
    if (
      this.#closed ||
      this.#operation !== undefined ||
      this.#installation.kind === COMPUTER_INSTALLATION.unsupported
    )
      return this.status()
    const controller = new AbortController()
    this.#controller = controller
    this.#installation = { kind: "verifying" }
    this.#operation = (async () => {
      await mkdir(this.options.root, { recursive: true, mode: 0o700 })
      controller.signal.throwIfAborted()
      await writeFile(join(this.options.root, "enabled"), "enabled\n", { mode: 0o600 })
      let release: (() => Promise<void>) | undefined
      while (release === undefined) {
        controller.signal.throwIfAborted()
        try {
          release = await lock(join(this.options.root, "installation"), {
            realpath: false,
            onCompromised: (error) => {
              this.#installation = { kind: "failed", message: error.message }
              controller.abort(error)
            }
          })
        } catch (cause) {
          if (!(cause instanceof Error) || !("code" in cause) || cause.code !== "ELOCKED")
            throw cause
          this.#installation = { kind: "waiting" }
          await sleep(5000, controller.signal)
        }
      }
      try {
        await this.#install(controller.signal)
      } finally {
        await release()
      }
    })()
      .catch((cause: unknown) => {
        if (!controller.signal.aborted)
          this.#installation = { kind: "failed", message: errorMessage(cause) }
      })
      .finally(() => {
        this.#operation = undefined
        this.#controller = undefined
      })
    return this.status()
  }

  async stop(): Promise<ComputerSetup> {
    this.#controller?.abort()
    await this.#operation
    await rm(join(this.options.root, "enabled"), { force: true })
    this.#installation = this.#available ? { kind: "installed" } : { kind: "disabled" }
    return this.status()
  }

  async close(): Promise<void> {
    this.#closed = true
    this.#controller?.abort()
    await this.#operation
  }

  async app(signal: AbortSignal): Promise<string> {
    if (this.#installation.kind === COMPUTER_INSTALLATION.unsupported)
      throw new Error("Native app control is available on macOS.")
    if (!this.#available && this.#operation !== undefined) {
      let abort: () => void = () => {}
      const cancelled = new Promise<never>((_, reject) => {
        abort = () => reject(signal.reason)
        signal.addEventListener("abort", abort, { once: true })
        if (signal.aborted) abort()
      })
      try {
        await Promise.race([this.#operation, cancelled])
      } finally {
        signal.removeEventListener("abort", abort)
      }
    }
    signal.throwIfAborted()
    if (!this.#available) {
      const state = this.#installation
      throw new Error(
        state.kind === COMPUTER_INSTALLATION.failed
          ? state.message
          : "Enable computer use in Settings → Permissions. Arden downloads and verifies its native helper."
      )
    }
    return driverApp(this.options.root)
  }

  async #install(signal: AbortSignal): Promise<void> {
    const root = this.options.root
    const app = driverApp(root)
    if (await exists(backupApp(root))) {
      await this.#idle(
        () =>
          recoverCuaApp(root, async (candidate) => {
            await verifyCuaApp({ app: candidate, signal })
          }),
        signal
      )
    }
    for (const entry of await readdir(root, { withFileTypes: true })) {
      if (entry.isDirectory() && entry.name.startsWith(".staging-")) {
        await rmTree(join(root, entry.name))
      }
    }
    const current = await verifyCuaApp({ app, signal }).catch(() => undefined)
    signal.throwIfAborted()
    if (current === CUA_RELEASE.version) {
      await rmTree(backupApp(root))
      this.#available = true
      this.#installation = { kind: "installed" }
      await rm(join(root, CUA_RELEASE.artifact.path), { force: true })
      await rm(join(root, `${CUA_RELEASE.artifact.path}.partial`), { force: true })
      return
    }
    this.#available = false
    const disk = await statfs(root)
    const needed = CUA_RELEASE.artifact.bytes + CUA_RELEASE.expandedBytes + 1024 * 1024 * 1024
    if (disk.bavail * disk.bsize < needed)
      throw new Error(
        "Not enough free disk space to install the native helper. Free some space, then retry."
      )
    const archive = join(root, CUA_RELEASE.artifact.path)
    const setDownloading = (receivedBytes: number) => {
      this.#installation = {
        kind: "downloading",
        receivedBytes,
        totalBytes: CUA_RELEASE.artifact.bytes
      }
    }
    setDownloading(0)
    await Effect.runPromise(
      downloadFile({
        file: CUA_RELEASE.artifact,
        destination: archive,
        fetch: globalThis.fetch,
        onBytes: setDownloading
      }),
      { signal }
    )
    this.#installation = { kind: "verifying" }
    const staged = await stageCuaApp(root, archive, signal)
    try {
      const notices = join(root, "notices", CUA_RELEASE.version)
      await mkdir(notices, { recursive: true })
      for (const file of ["LICENSE", "THIRD_PARTY_NOTICES.md"]) {
        await copyFile(join(staged.directory, CUA_RELEASE.directory, file), join(notices, file))
      }
      await this.#idle(
        () =>
          promoteCuaApp(root, staged.app, async (candidate) => {
            const version = await verifyCuaApp({
              app: candidate,
              signal: new AbortController().signal
            })
            if (version !== CUA_RELEASE.version)
              throw new Error("Installed Cua version did not match")
          }),
        signal
      )
      this.#available = true
      this.#installation = { kind: "installed" }
      await rm(archive, { force: true })
    } finally {
      await rmTree(staged.directory)
    }
  }

  async #idle(operation: () => Promise<void>, signal: AbortSignal): Promise<void> {
    while (true) {
      signal.throwIfAborted()
      const running = await cuaAppIsRunning(driverApp(this.options.root))
      if (!running && (await this.options.maintain(operation))) return
      this.#installation = { kind: "waiting" }
      await sleep(5000, signal)
    }
  }
}
