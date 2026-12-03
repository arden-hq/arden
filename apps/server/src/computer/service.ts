import type { ComputerSetup } from "@arden-hq/protocol/computer"
import { Context, Effect, Layer, Schema } from "effect"
import { access, rm, writeFile } from "node:fs/promises"
import { KeyedSerialQueue } from "../mcp/serial.js"
import type { ComputerCursorEvent } from "./contract.js"
import { ComputerControl } from "./control.js"
import { NativeDriver } from "./driver.js"
import { CuaSetup } from "./install.js"

const desktopPid = (): number | undefined => {
  const pid = Number(process.env.ARDEN_DESKTOP_PROCESS_PID)
  return Number.isInteger(pid) && pid > 0 ? pid : undefined
}

export class ComputerService extends Context.Service<
  ComputerService,
  {
    readonly driver: NativeDriver
    readonly control: ComputerControl
    readonly setup: CuaSetup
    readonly setupStatus: () => ComputerSetup
    readonly permissions: () => void
    readonly emitCursor: (event: ComputerCursorEvent) => void
    readonly pause: () => Promise<void>
    readonly resume: () => Promise<void>
  }
>()("arden/computer/ComputerService") {
  static readonly layer = (options: {
    readonly pauseFile: string
    readonly installRoot: string
    readonly onCursor?: ((event: ComputerCursorEvent) => void) | undefined
  }) =>
    Layer.effect(
      ComputerService,
      Effect.gen(function* () {
        const driver: NativeDriver = yield* Effect.acquireRelease(
          Effect.sync(
            () =>
              new NativeDriver(async (signal): Promise<string> => {
                await initialized
                return setup.app(signal)
              }, desktopPid())
          ),
          (d) => Effect.promise(() => d.close())
        )
        const setup: CuaSetup = yield* Effect.acquireRelease(
          Effect.sync(
            () =>
              new CuaSetup({
                root: options.installRoot,
                maintain: (operation) => driver.maintain(operation)
              })
          ),
          (s) => Effect.promise(() => s.close())
        )
        const initialized: Promise<void> = setup.initialize()
        yield* Effect.forkScoped(Effect.promise(() => initialized))
        const control = new ComputerControl()
        const paused = yield* Effect.promise(() =>
          access(options.pauseFile).then(
            () => true,
            (cause: unknown) => !Schema.is(Schema.Struct({ code: Schema.Literal("ENOENT") }))(cause)
          )
        )
        if (paused) control.pause()
        const queue = new KeyedSerialQueue()
        let revision = 0
        const emitCursor = (event: ComputerCursorEvent): void => {
          options.onCursor?.(event)
        }
        return ComputerService.of({
          driver,
          control,
          setup,
          setupStatus: () => ({ ...setup.status(), permissions: driver.permissionStatus() }),
          permissions: () => driver.setupPermissions(),
          emitCursor,
          pause: () => {
            revision++
            emitCursor({ kind: "hide" })
            control.pause()
            return queue.run("takeover", async () => {
              try {
                await writeFile(options.pauseFile, "paused\n", { mode: 0o600 })
              } finally {
                await driver.stop()
              }
            })
          },
          resume: () => {
            const requested = ++revision
            return queue.run("takeover", async () => {
              await rm(options.pauseFile, { force: true })
              if (requested === revision) control.resume()
            })
          }
        })
      })
    )
}
