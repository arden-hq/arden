import { expect, test } from "bun:test";

const { surfaceArgument } = await import("../electron/ipc-contract.cjs");
const { ardenWindowArguments, keepHiddenRenderersLive } =
  await import("../electron/renderer-frames.cjs");

test("hidden windows keep full-speed timers and merge with existing disabled features", () => {
  const switches = new Map<string, string>([["disable-features", "Foo"]]);
  const app = {
    commandLine: {
      appendSwitch: (name: string, value = "") => switches.set(name, value),
      getSwitchValue: (name: string) => switches.get(name) ?? ""
    }
  };
  keepHiddenRenderersLive(app);
  expect(switches.has("disable-background-timer-throttling")).toBe(true);
  expect(switches.has("disable-renderer-backgrounding")).toBe(true);
  const features = (switches.get("disable-features") ?? "").split(",");
  expect(features).toContain("Foo");
  expect(features).toContain("IntensiveWakeUpThrottling");
});

test("window arguments pass the IPC surface without disabling compositor-threaded animations", () => {
  for (const surface of ["ardenDesktop", "permissionHelper"] as const) {
    const args = ardenWindowArguments(surface);
    expect(args).toEqual([surfaceArgument(surface)]);
    expect(args).not.toContain("--disable-threaded-animation");
  }
});
