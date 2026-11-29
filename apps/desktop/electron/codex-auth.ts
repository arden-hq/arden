import fs from "node:fs/promises";
import path from "node:path";
import type { BrowserWindow, IpcMain } from "electron";
import {
  ChatGptLoginError,
  chatGptCredentials,
  startChatGptLogin,
  type ChatGptLoginStore,
  type ChatGptTokens,
  type PendingChatGptLogin
} from "./vendor/chatgpt-login.cjs";
import { writeAtomic } from "./vendor/std.cjs";
import { isMissingFile } from "./errno-values.cjs";
import { defineHandlers, ipcContract as ipc } from "./ipc-contract.cjs";
import type { TrustPolicies } from "./ipc-contract-types.cjs";
import { isRecord, parseJsonText } from "./unknown.cjs";

type AuthIssue = "secure_storage" | "saved_credentials" | "sign_out";

type LoginReason =
  | "callback_port"
  | "denied"
  | "token_exchange"
  | "refresh_rejected"
  | "timeout"
  | "cancelled"
  | "unreadable_store";

const ISSUE_MESSAGES: Readonly<Record<AuthIssue, string>> = {
  secure_storage: "Secure credential storage is unavailable on this device.",
  saved_credentials: "Saved Codex credentials could not be opened.",
  sign_out: "Codex credentials could not be removed."
};

const LOGIN_MESSAGES: Readonly<Record<LoginReason, string>> = {
  callback_port: "Codex sign-in could not start. Check whether another app is using port 1455.",
  denied: "OpenAI sign-in was cancelled.",
  token_exchange: "OpenAI sign-in did not complete. Try again.",
  refresh_rejected: "OpenAI sign-in expired. Sign in again.",
  timeout: "Sign-in expired. Try again.",
  cancelled: "Sign-in was cancelled.",
  unreadable_store: "Saved Codex credentials could not be opened."
};

const BROWSER_OPEN_MESSAGE = "The sign-in page could not be opened.";

export type CodexStatus = Readonly<
  | { state: "unavailable"; message: string; canReset?: true }
  | { state: "signing_in" }
  | { state: "connected" | "disconnected"; message?: string }
>;

export interface CodexSafeStorage {
  encryptString(plainText: string): Buffer;
  decryptString(encrypted: Buffer): string;
  isEncryptionAvailable?: () => boolean;
}

interface CodexCredential {
  readonly accessToken: string;
  readonly accountId?: string;
}

export interface CodexAuthOptions {
  safeStorage?: CodexSafeStorage;
  userDataPath?: unknown;
  fetch?: (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
  openExternal?: (url: string) => Promise<unknown>;
  onStatusChange?: (status: CodexStatus) => void;
  onCredentialTiming?: (timing: { loadMs: number; refreshMs: number | null }) => void;
  callbackPort?: number;
  issuer?: string;
}

export interface CodexAuth {
  readonly status: () => Promise<CodexStatus>;
  readonly signIn: () => Promise<CodexStatus>;
  readonly signOut: () => Promise<CodexStatus>;
  readonly getCredential: (request?: {
    forceRefresh?: boolean;
    signal?: AbortSignal;
  }) => Promise<CodexCredential | null>;
  readonly dispose: () => void;
}

function parseStoredTokens(value: unknown): ChatGptTokens | null {
  if (!isRecord(value) || Array.isArray(value)) return null;
  if (typeof value.access !== "string" || value.access.length === 0) return null;
  if (typeof value.refresh !== "string" || value.refresh.length === 0) return null;
  if (typeof value.expires !== "number" || !Number.isFinite(value.expires) || value.expires <= 0)
    return null;
  const accountId =
    typeof value.accountId === "string" && value.accountId.length > 0 ? value.accountId : undefined;
  return {
    access: value.access,
    refresh: value.refresh,
    expires: Math.trunc(value.expires),
    accountId
  };
}

function createEncryptedStore(
  safeStorage: CodexSafeStorage,
  encryptedPath: string
): ChatGptLoginStore & { encryptionAvailable: () => boolean } {
  let tail: Promise<unknown> = Promise.resolve();
  const serialize = <T>(work: () => Promise<T>): Promise<T> => {
    const run = tail.then(work, work);
    tail = run.catch(() => undefined);
    return run;
  };
  const encryptionAvailable = (): boolean => {
    try {
      return (
        typeof safeStorage.isEncryptionAvailable === "function" &&
        safeStorage.isEncryptionAvailable()
      );
    } catch {
      return false;
    }
  };
  const read = async (): Promise<ChatGptTokens | undefined> => {
    if (!encryptionAvailable()) throw new Error("secure_storage");
    let encrypted: Buffer;
    try {
      encrypted = await fs.readFile(encryptedPath);
    } catch (error) {
      if (isMissingFile(error)) return undefined;
      throw new Error("saved_credentials", { cause: error });
    }
    try {
      const parsed = parseStoredTokens(parseJsonText(safeStorage.decryptString(encrypted)));
      if (parsed === null) throw new Error("saved_credentials");
      return parsed;
    } catch (error) {
      throw new Error("saved_credentials", { cause: error });
    }
  };
  const writeUnlocked = async (tokens: ChatGptTokens): Promise<void> => {
    if (!encryptionAvailable()) throw new Error("secure_storage");
    await fs.mkdir(path.dirname(encryptedPath), { recursive: true, mode: 0o700 });
    const payload = JSON.stringify({
      type: "oauth",
      access: tokens.access,
      refresh: tokens.refresh,
      expires: tokens.expires,
      ...(tokens.accountId ? { accountId: tokens.accountId } : {})
    });
    const encrypted = safeStorage.encryptString(payload);
    if (!Buffer.isBuffer(encrypted)) throw new Error("secure_storage");
    await writeAtomic(encryptedPath, encrypted);
  };
  return {
    encryptionAvailable,
    read,
    write: (tokens) => serialize(() => writeUnlocked(tokens)),
    remove: () => serialize(() => fs.rm(encryptedPath, { force: true }))
  };
}

function withAbort<T>(promise: Promise<T>, signal: AbortSignal | undefined): Promise<T | null> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.resolve(null);
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (value: T | null, error?: unknown): void => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", onAbort);
      if (error !== undefined) reject(error);
      else resolve(value);
    };
    const onAbort = (): void => finish(null);
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => finish(value),
      (error: unknown) => finish(null, error)
    );
  });
}

function issueOf(error: unknown): AuthIssue {
  if (error instanceof Error && error.message === "secure_storage") return "secure_storage";
  return "saved_credentials";
}

export function createCodexAuth(options?: CodexAuthOptions): CodexAuth {
  const {
    safeStorage: givenSafeStorage,
    userDataPath,
    fetch: givenFetch,
    openExternal: givenOpenExternal,
    onStatusChange = () => {},
    onCredentialTiming = () => {},
    callbackPort,
    issuer
  } = options ?? {};
  if (
    !givenSafeStorage ||
    typeof givenSafeStorage.encryptString !== "function" ||
    typeof givenSafeStorage.decryptString !== "function"
  ) {
    throw new TypeError("Electron safeStorage is required");
  }
  if (typeof userDataPath !== "string" || !path.isAbsolute(userDataPath)) {
    throw new TypeError("The Electron userData path must be absolute");
  }
  if (typeof givenFetch !== "function") throw new TypeError("A fetch implementation is required");
  if (typeof givenOpenExternal !== "function") throw new TypeError("openExternal is required");

  const encryptedPath = path.join(userDataPath, "auth", "openai-codex-auth.bin");
  const store = createEncryptedStore(givenSafeStorage, encryptedPath);
  const credentials = chatGptCredentials({
    store,
    fetch: givenFetch,
    ...(issuer !== undefined ? { issuer } : {})
  });

  let connected: boolean | undefined;
  let issue: AuthIssue | null = null;
  let pending: PendingChatGptLogin | null = null;
  let signInPromise: Promise<CodexStatus> | null = null;
  let authGeneration = 0;

  const snapshot = (): CodexStatus => {
    if (issue !== null) {
      return Object.freeze({
        state: "unavailable",
        message: ISSUE_MESSAGES[issue],
        ...(issue !== "secure_storage" ? { canReset: true as const } : {})
      });
    }
    if (pending !== null) return Object.freeze({ state: "signing_in" });
    return Object.freeze({
      state: connected ? "connected" : "disconnected"
    });
  };

  const notify = (): void => {
    try {
      onStatusChange(snapshot());
    } catch {}
  };

  const syncFromStore = async (): Promise<boolean> => {
    if (connected !== undefined && issue === null) return connected;
    const generation = authGeneration;
    try {
      const tokens = await store.read();
      if (generation !== authGeneration) return false;
      connected = tokens !== undefined;
      issue = null;
      return connected;
    } catch (error) {
      if (generation !== authGeneration) return false;
      connected = false;
      issue = issueOf(error);
      return false;
    }
  };

  const beginSignIn = async (): Promise<CodexStatus> => {
    await syncFromStore();
    if (issue !== null || connected) return snapshot();
    const generation = authGeneration;
    let login: PendingChatGptLogin;
    try {
      login = await startChatGptLogin({
        fetch: givenFetch,
        ...(callbackPort !== undefined ? { port: callbackPort } : {}),
        ...(issuer !== undefined ? { issuer } : {})
      });
    } catch (error) {
      const message =
        error instanceof ChatGptLoginError
          ? LOGIN_MESSAGES[error.reason]
          : LOGIN_MESSAGES.callback_port;
      return Object.freeze({ state: "disconnected", message });
    }
    pending = login;
    notify();
    try {
      await givenOpenExternal(login.url);
    } catch {
      login.cancel();
      await login.tokens.catch(() => undefined);
      if (pending === login) pending = null;
      notify();
      return Object.freeze({ state: "disconnected", message: BROWSER_OPEN_MESSAGE });
    }
    try {
      const tokens = await login.tokens;
      if (generation !== authGeneration) {
        return Object.freeze({
          state: "disconnected",
          message: LOGIN_MESSAGES.cancelled
        });
      }
      await store.write(tokens);
      if (generation !== authGeneration) {
        await store.remove().catch(() => undefined);
        return Object.freeze({
          state: "disconnected",
          message: LOGIN_MESSAGES.cancelled
        });
      }
      connected = true;
      issue = null;
      if (pending === login) pending = null;
      notify();
      return Object.freeze({ state: "connected" });
    } catch (error) {
      if (pending === login) pending = null;
      notify();
      const message =
        error instanceof ChatGptLoginError
          ? LOGIN_MESSAGES[error.reason]
          : LOGIN_MESSAGES.token_exchange;
      return Object.freeze({ state: "disconnected", message });
    }
  };

  const signIn = (): Promise<CodexStatus> => {
    if (signInPromise !== null) return signInPromise;
    const run = beginSignIn().finally(() => {
      if (signInPromise === run) signInPromise = null;
    });
    signInPromise = run;
    return run;
  };

  const status = async (): Promise<CodexStatus> => {
    await syncFromStore();
    return snapshot();
  };

  const getCredential = async ({
    forceRefresh = false,
    signal
  }: { forceRefresh?: boolean; signal?: AbortSignal } = {}): Promise<CodexCredential | null> => {
    if (signal?.aborted) return null;
    const startedAt = performance.now();
    try {
      const credential = await withAbort(credentials.get({ forceRefresh }), signal);
      const elapsedMs = Math.round(performance.now() - startedAt);
      try {
        onCredentialTiming({ loadMs: elapsedMs, refreshMs: forceRefresh ? elapsedMs : null });
      } catch {}
      if (credential === null || credential === undefined || signal?.aborted) {
        if (credential === undefined) connected = false;
        return null;
      }
      connected = true;
      issue = null;
      return Object.freeze({
        accessToken: credential.accessToken,
        ...(credential.accountId ? { accountId: credential.accountId } : {})
      });
    } catch (error) {
      if (error instanceof ChatGptLoginError && error.reason === "refresh_rejected") {
        authGeneration += 1;
        connected = false;
        issue = null;
        notify();
      }
      throw error;
    }
  };

  const signOut = async (): Promise<CodexStatus> => {
    authGeneration += 1;
    pending?.cancel();
    pending = null;
    connected = false;
    issue = null;
    try {
      await store.remove();
    } catch {
      issue = "sign_out";
    }
    notify();
    return snapshot();
  };

  const dispose = (): void => {
    pending?.cancel();
    pending = null;
  };

  return Object.freeze({ status, signIn, signOut, getCredential, dispose });
}

export function publishCodexStatus(
  getWindow: () => BrowserWindow | null
): (state: CodexStatus) => void {
  return (state) => {
    const window = getWindow();
    if (!window || window.isDestroyed()) return;
    window.webContents.send(ipc.codex.onStatus.channel, state);
  };
}

export function registerCodexIpc({
  ipcMain,
  trust,
  codexAuth,
  credentialChanged
}: {
  ipcMain: IpcMain;
  trust: TrustPolicies<typeof ipc.codex>;
  codexAuth: CodexAuth;
  credentialChanged: () => Promise<unknown>;
}): void {
  defineHandlers(
    ipcMain,
    ipc.codex,
    {
      status: () => codexAuth.status(),
      signIn: async () => {
        const current = await codexAuth.signIn();
        if (current.state === "connected") await credentialChanged();
        return current;
      },
      signOut: async () => {
        const current = await codexAuth.signOut();
        await credentialChanged();
        return current;
      }
    },
    trust
  );
}
