import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { expect, it } from "vitest"
import { promptClock } from "../src/context/system-context.js"
import { readClockFile } from "../src/runtime/clock.js"
import { parseSettings, SettingsError } from "../src/serve/settings.js"
import { LOCAL_SANDBOX } from "../src/storage/local-paths.js"
import { shellInvocation, shellRuntime } from "../src/tools/shell-invocation.js"
import { shellAccess } from "../src/tools/shell-policy.js"

it("runs with the access the model asks for, and the chat's default otherwise", () => {
  expect(shellAccess(undefined, "sandbox", false)).toBe("sandbox")
  expect(shellAccess(true, "network", false)).toBe("network")
  expect(shellAccess(true, undefined, false)).toBe("host")
  expect(shellAccess(true, undefined, true)).toBe("sandbox")
  expect(shellAccess(true, "host", true)).toBe("host")
  expect(shellAccess(true, "network", true)).toBe("network")
})

it("runs every command on the host when the server has its sandbox off", () => {
  expect(shellAccess(false, "sandbox", false)).toBe("host")
  expect(shellAccess(false, "network", true)).toBe("host")
  expect(shellAccess(false, undefined, true)).toBe("host")
})

it("uses configured shell executable and preserves TZ for unconfined host commands", async () => {
  const invocation = await shellInvocation(
    "date",
    "/tmp",
    {
      cwd: "/tmp",
      writeRoot: null,
      localRoots: [],
      sandbox: LOCAL_SANDBOX.hostApproved,
      network: true
    },
    shellRuntime({
      environment: { PATH: "/home/agent/bin", TZ: "UTC" },
      loginPath: undefined,
      shell: "/home/agent/bin/bash"
    })
  )
  expect(invocation.executable).toBe("/home/agent/bin/bash")
  expect(invocation.args).toEqual(["-c", "date"])
  expect(invocation.env["TZ"]).toBe("UTC")
  expect(invocation.env["PATH"]).toBe("/home/agent/bin")
})

it("rejects settings.shell unless commandSandbox is false", () => {
  expect(() =>
    parseSettings({ dataDirectory: "/tmp/arden-test", shell: "/home/agent/bin/bash" })
  ).toThrow(SettingsError)
  expect(
    parseSettings({
      dataDirectory: "/tmp/arden-test",
      commandSandbox: false,
      shell: "/home/agent/bin/bash",
      clockFile: "/tmp/faketime.rc"
    })
  ).toMatchObject({
    commandSandbox: false,
    shell: "/home/agent/bin/bash",
    clockFile: "/tmp/faketime.rc"
  })
})

it("reads simulated UTC timestamps from clockFile and throws on corrupt stamps", () => {
  const dir = mkdtempSync(join(tmpdir(), "arden-clock-"))
  try {
    const file = join(dir, "faketime.rc")
    expect(readClockFile(file)).toBeUndefined()
    writeFileSync(file, "\n")
    expect(readClockFile(file)).toBeUndefined()
    writeFileSync(file, "2025-09-01 07:00:00\n")
    expect(readClockFile(file)?.toISOString()).toBe("2025-09-01T07:00:00.000Z")
    expect(promptClock(file)().toISOString()).toBe("2025-09-01T07:00:00.000Z")
    writeFileSync(file, "@2025-09-01 07:05:00\n")
    expect(promptClock(file)().toISOString()).toBe("2025-09-01T07:05:00.000Z")
    writeFileSync(file, "+2d\n")
    expect(() => readClockFile(file)).toThrow("Invalid clockFile timestamp")
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
