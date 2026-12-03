import { describe, expect, test } from "bun:test";
import { daemonEnvironment } from "../electron/daemon-environment.ts";

describe("daemonEnvironment allowlist", () => {
  test("passes allowlisted OS, proxy, and Arden runtime vars while scrubbing secrets and loaders", () => {
    const env = daemonEnvironment({
      HOME: "/Users/test",
      PATH: "/usr/bin:/bin",
      HTTPS_PROXY: "http://proxy.internal:8080",
      ARDEN_RELAY_URL: "https://relay.example",
      NODE_ENV: "development",
      AWS_SECRET_ACCESS_KEY: "super-secret",
      ANTHROPIC_API_KEY: "sk-ant-secret",
      GITHUB_TOKEN: "ghp_secret",
      NODE_OPTIONS: "--require=/tmp/evil.cjs",
      DYLD_INSERT_LIBRARIES: "/tmp/evil.dylib",
      ELECTRON_RUN_AS_NODE: "1"
    });

    expect(env.HOME).toBe("/Users/test");
    expect(env.PATH).toBe("/usr/bin:/bin");
    expect(env.HTTPS_PROXY).toBe("http://proxy.internal:8080");
    expect(env.ARDEN_RELAY_URL).toBe("https://relay.example");
    expect(env.NODE_ENV).toBe("development");
    expect(env.NODE_USE_SYSTEM_CA).toBe("1");
    expect(env.ARDEN_DESKTOP_PROCESS_PID).toBe(String(process.pid));

    expect(env.AWS_SECRET_ACCESS_KEY).toBeUndefined();
    expect(env.ANTHROPIC_API_KEY).toBeUndefined();
    expect(env.GITHUB_TOKEN).toBeUndefined();
    expect(env.NODE_OPTIONS).toBeUndefined();
    expect(env.DYLD_INSERT_LIBRARIES).toBeUndefined();
    expect(env.ELECTRON_RUN_AS_NODE).toBeUndefined();
  });
});
