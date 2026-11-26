const { execFile } = require("node:child_process");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { promisify } = require("node:util");
const { createCdpBridge } = require("./browser-cdp-bridge.cjs");
const { fieldOf, isRecord, parseJsonText } = require("./unknown.cjs");
const { cutText, sleep } = require("./vendor/std.cjs");

/**
 * @typedef {Pick<InstanceType<typeof import("./browser-manager.cjs").BrowserManager>,
 *   "requireTab" | "acquireAgentActivity" | "reportAgentPointer">} AdapterBrowserManager
 */
/** @typedef {import("./browser-tab.cjs").BrowserTab} BrowserTab */
/**
 * @typedef {(file: string, args: string[], options: { signal: AbortSignal, timeout: number, maxBuffer: number, env: NodeJS.ProcessEnv })
 *   => Promise<{ stdout: string, stderr: string }>} ExecFile
 */
/** @typedef {{ signal?: AbortSignal, timeoutMs?: number, maxOutputChars?: number }} ExecuteOptions */

const execFileAsync = promisify(execFile);
const ALLOWED_COMMANDS = new Set([
  "check",
  "click",
  "dblclick",
  "fill",
  "find",
  "focus",
  "hover",
  "press",
  "read",
  "screenshot",
  "scroll",
  "select",
  "snapshot",
  "type",
  "uncheck",
  "upload",
  "wait"
]);
const LOCATOR_POLICY_ACTIONS = [
  "getbyalttext",
  "getbylabel",
  "getbyplaceholder",
  "getbyrole",
  "getbytestid",
  "getbytext",
  "getbytitle"
];
// "close" ends a tab's session process when the tab is handed over to the owner (`endSession`);
// the agent cannot send it, since `execute` takes only ALLOWED_COMMANDS.
const INTERNAL_POLICY_ACTIONS = [
  "boundingbox",
  "close",
  "launch",
  "url",
  "waitforloadstate",
  "waitforurl"
];
const ACTION_POLICY = Object.freeze({
  default: "deny",
  // These names are emitted internally by the CLI while attaching to Arden's
  // CDP target, resolving semantic locators, or translating supported waits.
  // None is exposed as a raw Arden tool command.
  allow: [
    ...new Set([...ALLOWED_COMMANDS, ...INTERNAL_POLICY_ACTIONS, ...LOCATOR_POLICY_ACTIONS])
  ].sort(),
  deny: ["batch", "cookies", "eval", "network", "storage"],
  confirm: []
});
const DAEMON_STARTUP_FAILURE = "Daemon process exited during startup";

/** The agent-browser session that drives one tab. */
const sessionName = (/** @type {string} */ tabRef) =>
  `arden-${tabRef.replace(/[^a-zA-Z0-9_-]/g, "-")}`;

/**
 * Where agent-browser keeps each session's socket, process id and files. Arden runs it without
 * AGENT_BROWSER_SOCKET_DIR or AGENT_BROWSER_NAMESPACE (`daemonEnv`), so it is always this folder.
 */
const SESSION_FOLDER = path.join(os.homedir(), ".agent-browser");

/** @param {Record<string, string>} settings */
function daemonEnv(settings) {
  const env = { ...process.env, ...settings };
  delete env.AGENT_BROWSER_SOCKET_DIR;
  delete env.AGENT_BROWSER_NAMESPACE;
  return env;
}

/** @param {number} pid */
function running(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return fieldOf(error, "code") === "EPERM";
  }
}

/** @param {number} pid @param {number} ms */
async function ended(pid, ms) {
  for (const deadline = Date.now() + ms; Date.now() < deadline;) {
    if (!running(pid)) return true;
    await sleep(50);
  }
  return !running(pid);
}

/** @param {unknown} result */
function isRecoverableConnectionResult(result) {
  return Boolean(
    isRecord(result) &&
    result.success === false &&
    typeof result.error === "string" &&
    result.error.startsWith("CDP WebSocket connect failed:")
  );
}

/** @param {unknown} result */
function isTransientDaemonStartupResult(result) {
  return Boolean(
    isRecord(result) &&
    result.success === false &&
    typeof result.error === "string" &&
    result.error.includes(DAEMON_STARTUP_FAILURE)
  );
}

/** @param {unknown} value */
function titleCaseAction(value) {
  const label = String(value ?? "")
    .replaceAll(/[-_]+/g, " ")
    .trim();
  return label ? `${label[0].toUpperCase()}${label.slice(1)}` : "Working";
}

/** @param {string} command @param {readonly string[]} [args] */
function describeAgentActivity(command, args = []) {
  if (command === "find") {
    const action = args[2] ?? "interact";
    const nameIndex = args.indexOf("--name");
    const target = nameIndex >= 0 ? args[nameIndex + 1] : args[1];
    const verb = titleCaseAction(
      action === "dblclick" ? "double-clicking" : `${action}ing`
    ).replace("Typeing", "Typing");
    return target ? `${verb} ${cutText(String(target), 80)}` : verb;
  }
  if (command === "snapshot" || command === "read") return "Reading page";
  if (command === "screenshot") return "Capturing page";
  if (command === "upload") return "Uploading file";
  if (command === "scroll") return `Scrolling ${args[0] ?? "page"}`;
  if (command === "wait") return "Waiting for page";
  if (command === "press") return `Pressing ${cutText(String(args[0] ?? "key"), 32)}`;
  if (command === "dblclick") return "Double-clicking";
  if (command === "click") return "Clicking";
  if (command === "fill") return "Filling field";
  if (command === "type") return "Typing";
  return titleCaseAction(command);
}

class AgentBrowserAdapter {
  /**
   * @param {{
   *   binaryPath: string,
   *   browserManager: AdapterBrowserManager,
   *   userDataPath: string,
   *   bridge?: Pick<ReturnType<typeof createCdpBridge>, "issue">,
   *   execFileImpl?: ExecFile,
   *   sessionFolder?: string,
   * }} options
   */
  constructor({
    binaryPath,
    browserManager,
    userDataPath,
    bridge = createCdpBridge(),
    execFileImpl = execFileAsync,
    sessionFolder = SESSION_FOLDER
  }) {
    this._binaryPath = binaryPath;
    this._browserManager = browserManager;
    this._userDataPath = userDataPath;
    this._bridge = bridge;
    this._execFile = execFileImpl;
    this._sessionFolder = sessionFolder;
    /** @type {Map<string, import("./browser-cdp-bridge.cjs").CdpConnection>} */
    this._connections = new Map();
    /** @type {Map<string, AbortController>} */
    this._active = new Map();
    this._policyPath = path.join(userDataPath, "browser", "agent-browser-policy.json");
  }

  async initialize() {
    await fs.mkdir(path.dirname(this._policyPath), { recursive: true });
    await fs.writeFile(this._policyPath, JSON.stringify(ACTION_POLICY, null, 2), { mode: 0o600 });
  }

  /**
   * @param {string} tabRef
   * @param {string} nodeRef
   * @param {{ signal?: AbortSignal }} [options]
   */
  async box(tabRef, nodeRef, { signal } = {}) {
    if (!/^@e[1-9][0-9]*$/.test(nodeRef)) throw new Error("Invalid browser node ref");
    const tab = this._browserManager.requireTab(tabRef);
    return this._executeWithTab(tabRef, tab, "get", ["box", nodeRef], {
      signal,
      timeoutMs: 10_000,
      maxOutputChars: 1_000
    });
  }

  /**
   * @param {string} tabRef
   * @param {string} command
   * @param {string[]} [args]
   * @param {ExecuteOptions} [options]
   * @returns {Promise<unknown>}
   */
  async execute(
    tabRef,
    command,
    args = [],
    { signal, timeoutMs = 30_000, maxOutputChars = 50_000 } = {}
  ) {
    if (!ALLOWED_COMMANDS.has(command))
      throw new Error(`Browser command is not allowed: ${command}`);
    if (
      !Array.isArray(args) ||
      args.some((value) => typeof value !== "string" || value.includes("\0"))
    ) {
      throw new Error("Browser command arguments must be strings");
    }
    if (!Number.isInteger(maxOutputChars) || maxOutputChars < 1_000 || maxOutputChars > 50_000) {
      throw new Error("Browser max output must be an integer between 1000 and 50000 characters");
    }
    const tab = this._browserManager.requireTab(tabRef);
    if (tab.ownership !== "agent")
      throw new Error("Browser control belongs to the user; resume agent control first");
    const releaseActivity = this._browserManager.acquireAgentActivity(
      tabRef,
      describeAgentActivity(command, args)
    );
    try {
      return await this._executeWithTab(tabRef, tab, command, args, {
        signal,
        timeoutMs,
        maxOutputChars
      });
    } finally {
      releaseActivity();
    }
  }

  /**
   * @param {string} tabRef
   * @param {BrowserTab} tab
   * @param {string} command
   * @param {string[]} args
   * @param {{ signal: AbortSignal | undefined, timeoutMs: number, maxOutputChars: number }} options
   */
  async _executeWithTab(tabRef, tab, command, args, { signal, timeoutMs, maxOutputChars }) {
    const sessionRef = sessionName(tabRef);
    const controller = new AbortController();
    const abort = () => controller.abort(signal?.reason);
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();
    const timeout = setTimeout(abort, Math.min(Math.max(timeoutMs, 100), 60_000));
    timeout.unref?.();
    this._active.set(tabRef, controller);
    try {
      controller.signal.throwIfAborted();
      const run = async () => {
        const connection = await this._connectionFor(tabRef, tab);
        controller.signal.throwIfAborted();
        const connectionArgs = [
          "--json",
          "--session",
          sessionRef,
          "--content-boundaries",
          "--max-output",
          String(maxOutputChars),
          "--idle-timeout",
          "5m",
          "--action-policy",
          this._policyPath,
          "--cdp",
          connection.url
        ];
        const commandArgs = [...connectionArgs, command, ...args];
        const executeOptions = {
          signal: controller.signal,
          timeout: Math.min(Math.max(timeoutMs, 100), 60_000) + 1_000,
          maxBuffer: 1_048_576,
          env: daemonEnv({
            AGENT_BROWSER_ACTION_POLICY: this._policyPath,
            AGENT_BROWSER_CONTENT_BOUNDARIES: "1",
            AGENT_BROWSER_MAX_OUTPUT: String(maxOutputChars)
          })
        };
        if (connection.refreshFrames) {
          const refreshFrames = connection.refreshFrames;
          await this._execFile(this._binaryPath, [...connectionArgs, "get", "url"], executeOptions);
          controller.signal.throwIfAborted();
          await refreshFrames();
          connection.refreshFrames = undefined;
        }
        const { stdout, stderr } = await this._execFile(
          this._binaryPath,
          commandArgs,
          executeOptions
        ).catch((error) => {
          // The CLI reports structured failures on stdout with exit code 1.
          // Killed/timed-out processes have an unknown outcome and must not retry.
          if (error.code === 1 && !error.killed && !error.signal && error.stdout?.trim())
            return error;
          throw error;
        });
        const body = stdout.trim();
        if (!body) throw new Error(stderr.trim() || "agent-browser returned no result");
        try {
          return /** @type {Record<string, unknown>} */ (parseJsonText(body));
        } catch {
          throw new Error("agent-browser returned invalid JSON");
        }
      };

      // Always provide --cdp, even while cached: a worker may expire between
      // calls. Omitting it lets its replacement launch an unrelated Chrome.
      let result = await run();
      if (
        (isTransientDaemonStartupResult(result) || isRecoverableConnectionResult(result)) &&
        !controller.signal.aborted
      ) {
        this._connections.get(tabRef)?.close();
        this._connections.delete(tabRef);
        result = await run();
      }
      if (isRecoverableConnectionResult(result)) {
        this._connections.get(tabRef)?.close();
        this._connections.delete(tabRef);
        return {
          ...result,
          error: "Arden's browser connection could not be restored. Retry the browser tool once."
        };
      }
      return result;
    } catch (error) {
      const detail = String(
        fieldOf(error, "stderr") ||
          fieldOf(error, "stdout") ||
          fieldOf(error, "message") ||
          "agent-browser command failed"
      ).trim();
      this._connections.get(tabRef)?.close();
      this._connections.delete(tabRef);
      throw new Error(cutText(detail, 2_000));
    } finally {
      clearTimeout(timeout);
      signal?.removeEventListener("abort", abort);
      if (this._active.get(tabRef) === controller) this._active.delete(tabRef);
    }
  }

  /** @param {string} tabRef @param {BrowserTab} tab */
  async _connectionFor(tabRef, tab) {
    const cached = this._connections.get(tabRef);
    if (cached) return cached;
    const connection = await this._bridge.issue(tab.guest, {
      onInput: (event) => this._browserManager.reportAgentPointer?.(tabRef, event),
      inputScale: () => tab.viewScale,
      onClose: () => {
        if (this._connections.get(tabRef) === connection) this._connections.delete(tabRef);
      }
    });
    this._connections.set(tabRef, connection);
    return connection;
  }

  /** @param {string} tabRef */
  cancel(tabRef) {
    this._active.get(tabRef)?.abort();
  }

  /** @param {string} tabRef */
  release(tabRef) {
    this.cancel(tabRef);
    this._connections.get(tabRef)?.close();
    this._connections.delete(tabRef);
  }

  /**
   * Ends the agent-browser process that drives a tab, for a tab handed over to the owner: its
   * connection to the tab is closed, the process is shut down with the CLI's own `close` (and
   * killed if it lingers), and its files (socket, process id, stream port, the tab's last address)
   * are removed. Resolves only once the process is confirmed gone; otherwise it throws.
   * @param {string} tabRef
   */
  async endSession(tabRef) {
    this.release(tabRef);
    const session = sessionName(tabRef);
    const folder = this._sessionFolder;
    const pidText = await fs.readFile(path.join(folder, `${session}.pid`), "utf8").catch(() => "");
    const pid = Number(pidText.trim());
    if (Number.isInteger(pid) && pid > 0 && running(pid)) {
      await this._execFile(this._binaryPath, ["--json", "--session", session, "close"], {
        signal: AbortSignal.timeout(10_000),
        timeout: 10_000,
        maxBuffer: 1_048_576,
        env: daemonEnv({ AGENT_BROWSER_ACTION_POLICY: this._policyPath })
      }).catch(() => undefined);
      if (!(await ended(pid, 3_000))) {
        try {
          process.kill(pid, "SIGKILL");
        } catch {}
      }
      if (!(await ended(pid, 2_000)))
        throw new Error("The browser tab's agent-browser process did not end");
    }
    const names = await fs.readdir(folder).catch(() => []);
    await Promise.all(
      names
        .filter((name) => name.startsWith(`${session}.`))
        .map((name) => fs.rm(path.join(folder, name), { force: true }))
    );
  }

  dispose() {
    for (const tabRef of new Set([...this._connections.keys(), ...this._active.keys()]))
      this.release(tabRef);
  }
}

module.exports = {
  AgentBrowserAdapter
};
