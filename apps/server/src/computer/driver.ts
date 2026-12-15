import { CONTENT_BLOCK_TYPE } from "@arden-hq/loop"
import type { ComputerApp, ComputerSetup } from "@arden-hq/protocol/computer"
import { errorMessage } from "@arden-hq/std/errors"
import { PLATFORM } from "@arden-hq/std/process"
import { sleep } from "@arden-hq/std/sleep"
import { after, type Timer } from "@arden-hq/std/timer"
import { CallToolResultSchema, type CallToolResult } from "@modelcontextprotocol/sdk/types.js"
import { Schema } from "effect"
import { execFile } from "node:child_process"
import { access, mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { promisify } from "node:util"
import { closeMcpClient, connectMcpClient, makeMcpClient } from "../mcp/client.js"
import { KeyedSerialQueue } from "../mcp/serial.js"
import { McpStdioTransport } from "../mcp/transport.js"
import { currentMillis } from "../runtime/clock.js"
import { NATIVE_DRIVER_TOOL, NativeObservations } from "./contract.js"
import { CUA_RELEASE, verifyCuaApp } from "./install.js"
import {
  appIdentities,
  nativeCallRefusal,
  windowCall,
  withoutOwnApps,
  type AppIdentity
} from "./own-windows.js"

const executeFile = promisify(execFile)
const CUA_OVERLAY_IDLE_HIDE_MS = 1000
const decodeAppMetadata = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Union([
      Schema.Struct({ kind: Schema.Literal("unidentified") }),
      Schema.Struct({
        kind: Schema.Literal("identified"),
        name: Schema.String,
        icon: Schema.String
      })
    ])
  )
)
const APP_METADATA_SCRIPT = `ObjC.import('AppKit');function run(args){var app=$.NSRunningApplication.runningApplicationWithProcessIdentifier(Number(args[0]));if(app.isNil())return JSON.stringify({kind:'unidentified'});var icon=$.NSImage.alloc.initWithSize($.NSMakeSize(32,32));icon.lockFocus;app.icon.drawInRectFromRectOperationFraction($.NSMakeRect(0,0,32,32),$.NSZeroRect,$.NSCompositingOperationCopy,1);icon.unlockFocus;var rep=$.NSBitmapImageRep.imageRepWithData(icon.TIFFRepresentation);var data=rep.representationUsingTypeProperties($.NSBitmapImageFileTypePNG,$({}));return JSON.stringify({kind:'identified',name:ObjC.unwrap(app.localizedName),icon:'data:image/png;base64,'+ObjC.unwrap(data.base64EncodedStringWithOptions(0))});}`

const isEnvelope = Schema.is(Schema.Struct({ content: Schema.Array(Schema.Unknown) }))
const isPendingExit = Schema.is(Schema.Struct({ exit_code: Schema.Literal(75) }))
const isGranted = Schema.is(
  Schema.Struct({ accessibility: Schema.Literal(true), screen_recording: Schema.Literal(true) })
)

const parseToolEnvelope = (raw: unknown, label: string): CallToolResult => {
  if (!isEnvelope(raw)) throw new Error(`Cua did not return a ${label} result`)
  return CallToolResultSchema.parse(raw)
}

const permissionGrantState = (raw: unknown): ComputerSetup["permissions"] => {
  const result = parseToolEnvelope(raw, "permission check")
  if (result.isError || !isGranted(result.structuredContent))
    throw new Error(
      "Allow CuaDriver under System & App Protection Override (or Accessibility on older macOS) and Screen & System Audio Recording in System Settings, then try again."
    )
  return { kind: "granted" }
}

const isSessionReady = (raw: unknown): boolean => {
  const result = parseToolEnvelope(raw, "computer-use session")
  if (!result.isError) return true
  if (
    isPendingExit(result.structuredContent) &&
    result.content.some(
      (part) =>
        part.type === CONTENT_BLOCK_TYPE.text && part.text.startsWith("permissions_pending:")
    )
  )
    return false
  throw new Error("Cua could not initialize the computer-use session")
}

interface DriverConnection {
  readonly app: string
  readonly client: ReturnType<typeof makeMcpClient>
  readonly transport: McpStdioTransport
  readonly directory: string
  readonly socket: string
  readonly binary: string
}

export class NativeDriver {
  readonly observations = new NativeObservations()
  readonly #queue = new KeyedSerialQueue()
  #connection: DriverConnection | undefined
  #epoch = new AbortController()
  #closed = false
  #idle: Timer | undefined
  #permissions: ComputerSetup["permissions"] = { kind: "idle" }
  #permissionJob: Promise<void> | undefined
  #app: { pid: number; at: number; metadata: ComputerApp } | undefined
  readonly #bundles = new Map<number, { readonly identity: AppIdentity; readonly at: number }>()

  constructor(
    readonly resolveApp: (signal: AbortSignal) => Promise<string>,
    readonly ownPid?: number
  ) {}

  async maintain(operation: () => Promise<void>): Promise<boolean> {
    return this.#queue.run("desktop", async () => {
      if (this.#connection !== undefined || this.#closed) return false
      await operation()
      return true
    })
  }

  permissionStatus(): ComputerSetup["permissions"] {
    return this.#permissions
  }

  setupPermissions(): void {
    if (this.#permissionJob !== undefined || this.#closed) return
    this.#idle?.cancel()
    this.#idle = undefined
    const signal = this.#epoch.signal
    this.#permissions = { kind: "running" }
    this.#permissionJob = (async () => {
      const app = await this.resolveApp(signal)
      await this.#queue.run("desktop", async () => {
        this.observations.clear()
        await this.#disconnect()
        try {
          const connection = await this.#connect(signal, app, true)
          const result = await connection.client.callTool(
            { name: "check_permissions", arguments: {} },
            CallToolResultSchema,
            { signal, timeout: 10_000 }
          )
          signal.throwIfAborted()
          this.#permissions = permissionGrantState(result)
        } finally {
          await this.#disconnect()
        }
      })
    })()
      .catch((cause: unknown) => {
        this.#permissions = signal.aborted
          ? { kind: "idle" }
          : { kind: "failed", message: errorMessage(cause) }
      })
      .finally(() => {
        this.#permissionJob = undefined
      })
  }

  async application(pid: number, signal: AbortSignal): Promise<ComputerApp> {
    if (this.#app?.pid === pid && currentMillis() - this.#app.at < 300_000)
      return this.#app.metadata
    const metadata = await executeFile(
      "/usr/bin/osascript",
      ["-l", "JavaScript", "-e", APP_METADATA_SCRIPT, String(pid)],
      { signal, timeout: 3000, maxBuffer: 64_000 }
    )
      .then(({ stdout }) => decodeAppMetadata(stdout))
      .catch((): ComputerApp => ({ kind: "unidentified" }))
    this.#app = { pid, at: currentMillis(), metadata }
    return metadata
  }

  async run<A>(
    signal: AbortSignal,
    operation: (
      call: (name: string, args: Readonly<Record<string, Schema.Json>>) => Promise<CallToolResult>
    ) => Promise<A>,
    options?: { readonly allowedApps?: ReadonlyArray<string> | undefined }
  ): Promise<A> {
    const epoch = this.#epoch.signal
    const app = this.#connection?.app ?? (await this.resolveApp(AbortSignal.any([signal, epoch])))
    return this.#queue.run("desktop", async () => {
      const active = AbortSignal.any([signal, epoch])
      active.throwIfAborted()
      if (this.#closed) throw new Error("Computer control is closed")
      this.#idle?.cancel()
      try {
        const connection = await this.#connect(active, app)
        active.throwIfAborted()
        const send = async (name: string, args: Readonly<Record<string, Schema.Json>>) => {
          const result = await connection.client.callTool(
            { name, arguments: args },
            CallToolResultSchema,
            { signal: active, timeout: 30_000 }
          )
          active.throwIfAborted()
          return CallToolResultSchema.parse(result)
        }
        return await operation(async (name, args) => {
          try {
            active.throwIfAborted()
            const refusal = await this.#ownWindowRefusal(name, args, send, options?.allowedApps)
            if (refusal !== undefined)
              return { isError: true, content: [{ type: "text", text: refusal }] }
            const result = await windowCall(name, args, this.ownPid, send)
            if (name !== NATIVE_DRIVER_TOOL.listApps) return result
            this.#learnBundles(result)
            return withoutOwnApps(result, this.ownPid, options?.allowedApps)
          } catch (cause) {
            this.observations.clear()
            await this.#disconnect()
            throw cause
          }
        })
      } finally {
        if (!this.#closed) this.#idle = after(15 * 60_000, () => void this.stop(), { unref: true })
      }
    })
  }

  #learnBundles(result: CallToolResult): void {
    const at = currentMillis()
    for (const [pid, identity] of appIdentities(result.structuredContent))
      this.#bundles.set(pid, { identity, at })
  }

  async #ownWindowRefusal(
    name: string,
    args: Readonly<Record<string, Schema.Json>>,
    send: (name: string, args: Readonly<Record<string, Schema.Json>>) => Promise<CallToolResult>,
    allowedApps?: ReadonlyArray<string>
  ): Promise<string | undefined> {
    const known = (pid: number): AppIdentity | undefined => {
      const entry = this.#bundles.get(pid)
      return entry !== undefined && currentMillis() - entry.at < 5_000 ? entry.identity : undefined
    }
    if (
      typeof args.pid === "number" &&
      name !== NATIVE_DRIVER_TOOL.listApps &&
      known(args.pid) === undefined
    ) {
      const listed = await send(NATIVE_DRIVER_TOOL.listApps, {})
      if (!listed.isError) this.#learnBundles(listed)
    }
    return nativeCallRefusal(args, this.ownPid, known, allowedApps)
  }

  async stop(): Promise<void> {
    this.#idle?.cancel()
    this.#epoch.abort(new Error("Computer control stopped; reacquire targets and observe again"))
    this.observations.clear()
    await this.#queue.run("desktop", () => this.#disconnect())
    await this.#permissionJob
    this.#epoch = new AbortController()
  }

  async close(): Promise<void> {
    this.#closed = true
    await this.stop()
  }

  async #connect(
    signal: AbortSignal,
    appPath: string,
    permissions = false
  ): Promise<DriverConnection> {
    if (this.#connection !== undefined) return this.#connection
    if (process.platform !== PLATFORM.darwin)
      throw new Error(
        "Native app control is available on macOS. See Settings → Permissions → Computer control for setup."
      )
    const app = resolve(appPath)
    const binary = join(app, "Contents/MacOS/cua-driver")
    await access(binary).catch(() => {
      throw new Error(
        "The configured Cua helper is missing. Open Settings → Permissions to repair computer-use setup."
      )
    })
    if ((await verifyCuaApp({ app, signal })) !== CUA_RELEASE.version)
      throw new Error(`Computer use requires Cua Driver ${CUA_RELEASE.version}`)
    const directory = await mkdtemp(join(tmpdir(), "arden-cua-"))
    const socket = join(directory, "driver.sock")
    const client = makeMcpClient()
    const transport = new McpStdioTransport({
      executable: binary,
      args: ["mcp", "--embedded", "--socket", socket],
      cwd: directory,
      environment: { PATH: "/usr/bin:/bin", CUA_DRIVER_EMBEDDED: "1" },
      secretValues: []
    })
    const connection = { client, transport, directory, socket, binary, app }
    this.#connection = connection
    try {
      await executeFile(
        "/usr/bin/open",
        [
          "-n",
          ...(permissions ? ["--env", "CUA_DRIVER_RS_PERMISSIONS_PANEL=1"] : ["-g"]),
          "-a",
          app,
          "--args",
          "serve",
          "--socket",
          socket,
          "--pid-file",
          join(directory, "driver.pid"),
          ...(permissions ? [] : ["--no-permissions-gate"])
        ],
        { signal, timeout: 10_000 }
      )
      const deadline = currentMillis() + (permissions ? 5 * 60_000 : 10_000)
      let ready = false
      while (currentMillis() < deadline) {
        signal.throwIfAborted()
        ready = await executeFile(binary, ["status", "--socket", socket], {
          signal,
          timeout: 2_000
        }).then(
          () => true,
          () => false
        )
        if (ready) break
        await sleep(100)
      }
      if (!ready)
        throw new Error(
          permissions
            ? "Permission setup did not finish. Use Set permissions to try again."
            : "The Cua helper did not start. Retry computer use."
        )
      await connectMcpClient(client, transport, 10_000)
      while (true) {
        signal.throwIfAborted()
        const session = await client.callTool(
          {
            name: "start_session",
            arguments: { cursor_motion: { idle_hide_ms: CUA_OVERLAY_IDLE_HIDE_MS } }
          },
          CallToolResultSchema,
          { signal, timeout: 10_000 }
        )
        if (isSessionReady(session)) return connection
        if (!permissions)
          throw new Error(
            "Complete permission setup in Settings → Permissions before computer use."
          )
        if (currentMillis() >= deadline)
          throw new Error("Permission setup did not finish. Use Set permissions to try again.")
        await sleep(1000, signal)
      }
    } catch (cause) {
      await this.#disconnect()
      throw cause
    }
  }

  async #disconnect(): Promise<void> {
    const connection = this.#connection
    this.#connection = undefined
    this.#bundles.clear()
    if (connection === undefined) return
    await closeMcpClient(connection)
    await executeFile(connection.binary, ["stop", "--socket", connection.socket], {
      timeout: 3_000
    }).catch(() => undefined)
    await rm(connection.directory, { recursive: true, force: true })
  }
}
