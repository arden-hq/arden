import { describe, expect, test } from "bun:test";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createCodexAuth, STATUS_STATE, type CodexSafeStorage } from "../electron/codex-auth.ts";

function fakeSafeStorage(available = true): CodexSafeStorage {
  return {
    isEncryptionAvailable: () => available,
    encryptString: (plain) => Buffer.from(`enc:${plain}`, "utf8"),
    decryptString: (buf) => {
      const text = buf.toString("utf8");
      if (!text.startsWith("enc:")) throw new Error("bad cipher");
      return text.slice(4);
    }
  };
}

describe("codex-auth", () => {
  test("reports disconnected when empty and unavailable when encryption is disabled", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "arden-codex-test-"));
    try {
      const auth = createCodexAuth({
        safeStorage: fakeSafeStorage(true),
        userDataPath: dir,
        fetch: async () => new Response("{}"),
        openExternal: async () => undefined
      });
      expect(await auth.status()).toEqual({ state: STATUS_STATE.disconnected });
      expect(await auth.getCredential()).toBeNull();

      const broken = createCodexAuth({
        safeStorage: fakeSafeStorage(false),
        userDataPath: dir,
        fetch: async () => new Response("{}"),
        openExternal: async () => undefined
      });
      const state = await broken.status();
      expect(state.state).toBe(STATUS_STATE.unavailable);
      auth.dispose();
      broken.dispose();
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  test("reads encrypted saved credentials, serves them, and clears on signOut", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "arden-codex-test-"));
    try {
      const storage = fakeSafeStorage(true);
      const authFile = path.join(dir, "auth", "openai-codex-auth.bin");
      await fs.mkdir(path.dirname(authFile), { recursive: true });
      await fs.writeFile(
        authFile,
        storage.encryptString(
          JSON.stringify({
            type: "oauth",
            access: "tok-access-1",
            refresh: "tok-refresh-1",
            expires: Date.now() + 3_600_000,
            accountId: "acct-42"
          })
        )
      );
      const states: string[] = [];
      const auth = createCodexAuth({
        safeStorage: storage,
        userDataPath: dir,
        fetch: async () => new Response("{}"),
        openExternal: async () => undefined,
        onStatusChange: (next) => states.push(next.state)
      });
      expect(await auth.status()).toEqual({ state: STATUS_STATE.connected });
      expect(await auth.getCredential()).toEqual({
        accessToken: "tok-access-1",
        accountId: "acct-42"
      });
      expect(await auth.signOut()).toEqual({ state: STATUS_STATE.disconnected });
      expect(states).toContain(STATUS_STATE.disconnected);
      expect(await auth.getCredential()).toBeNull();
      auth.dispose();
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  test("refreshes expiring token and clears session on permanent refresh rejection", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "arden-codex-test-"));
    try {
      const storage = fakeSafeStorage(true);
      const authFile = path.join(dir, "auth", "openai-codex-auth.bin");
      await fs.mkdir(path.dirname(authFile), { recursive: true });
      await fs.writeFile(
        authFile,
        storage.encryptString(
          JSON.stringify({
            type: "oauth",
            access: "expired-access",
            refresh: "tok-refresh-1",
            expires: Date.now() - 10_000,
            accountId: "acct-1"
          })
        )
      );
      const auth = createCodexAuth({
        safeStorage: storage,
        userDataPath: dir,
        fetch: async () =>
          new Response(JSON.stringify({ error: "invalid_grant" }), {
            status: 400,
            headers: { "content-type": "application/json" }
          }),
        openExternal: async () => undefined
      });
      await expect(auth.getCredential()).rejects.toThrow();
      expect(await auth.status()).toEqual({ state: STATUS_STATE.disconnected });
      auth.dispose();
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});
