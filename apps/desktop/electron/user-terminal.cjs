const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { isRecord } = require("./unknown.cjs");
const { coalesceOncePerFrame } = require("./event-batch.cjs");

const MAX_TERMINALS = 12;
const MAX_REPLAY = 512 * 1024;
const MAX_WRITE = 64 * 1024;

const TERMINAL_STATE_KIND = Object.freeze({
  running: "running",
  exited: "exited",
  closed: "closed"
});
/** @typedef {{ kind: "running" } | { kind: "exited", exitCode: number } | { kind: "closed" }} TerminalState */
/**
 * @typedef {{ type: "data", id: string, data: string, start: number, cursor: number }
 *   | { type: "exit", id: string, exitCode: number }} TerminalEvent
 */
/**
 * @typedef {{
 *   onData(listener: (data: string) => void): unknown,
 *   onExit(listener: (event: { exitCode: number }) => void): unknown,
 *   write(data: string): void,
 *   resize(cols: number, rows: number): void,
 *   kill(): void,
 * }} TerminalPty
 */
/**
 * @typedef {(file: string, args: string[], options: { name: string, cwd: string, cols: number, rows: number, env: NodeJS.ProcessEnv }) => TerminalPty} SpawnPty
 */

function createReplayRing() {
  /** @type {string[]} */
  const chunks = [];
  let length = 0;
  return {
    /** @param {string} data */
    push(data) {
      chunks.push(data);
      length += data.length;
      while (chunks.length > 1 && length - chunks[0].length >= MAX_REPLAY)
        length -= /** @type {string} */ (chunks.shift()).length;
    },
    text() {
      const joined = chunks.join("");
      return joined.length > MAX_REPLAY ? joined.slice(-MAX_REPLAY) : joined;
    }
  };
}

/**
 * @template O
 * @param {{ send: (owner: O, event: TerminalEvent) => void }} options
 */
function createUserTerminalRegistry({ send }) {
  /**
   * @typedef {{ id: string, owner: O, sessionId: string, cwd: string, cols: number, rows: number, pty: TerminalPty, replay: ReturnType<typeof createReplayRing>, output: { flush(): void }, cursor: number, state: TerminalState }} TerminalEntry
   */
  /** @type {Map<string, TerminalEntry>} */
  const terminals = new Map();
  /** @type {string | null} */
  let loginPath = null;

  /** @param {TerminalEntry} entry */
  function snapshot(entry) {
    return {
      id: entry.id,
      sessionId: entry.sessionId,
      cwd: entry.cwd,
      cols: entry.cols,
      rows: entry.rows,
      output: entry.replay.text(),
      cursor: entry.cursor,
      state: entry.state
    };
  }

  /** @param {O} owner @param {unknown} id */
  function owned(owner, id) {
    if (typeof id !== "string" || !/^[0-9a-f-]{36}$/.test(id))
      throw new Error("Invalid terminal ID");
    const entry = terminals.get(id);
    if (!entry || entry.owner !== owner) throw new Error("Terminal unavailable");
    return entry;
  }

  /** @param {O} owner @param {unknown} input */
  function open(owner, input) {
    if (!isRecord(input)) throw new Error("Invalid terminal request");
    const { sessionId, cols, rows } = input;
    const cwd = input.cwd === undefined ? os.homedir() : input.cwd;
    if (typeof sessionId !== "string" || sessionId.length < 1 || sessionId.length > 256)
      throw new Error("Invalid session ID");
    if (
      typeof cwd !== "string" ||
      cwd.length < 1 ||
      cwd.length > 4096 ||
      !path.isAbsolute(cwd) ||
      cwd.includes("\0")
    )
      throw new Error("Invalid terminal folder");
    const realCwd = fs.realpathSync(cwd);
    if (!fs.statSync(realCwd).isDirectory()) throw new Error("Terminal folder is not a directory");
    const size = dimensions(cols, rows);
    if ([...terminals.values()].filter((entry) => entry.owner === owner).length >= MAX_TERMINALS) {
      throw new Error("Close a terminal before opening another.");
    }

    const shell = process.env.SHELL || "/bin/sh";
    const env = {
      ...process.env,
      ...(loginPath === null ? {} : { PATH: loginPath }),
      TERM: "xterm-256color"
    };
    /** @type {SpawnPty} */
    const spawnPty = require("node-pty").spawn;
    const pty = spawnPty(shell, [], {
      name: "xterm-256color",
      cwd: realCwd,
      cols: size.cols,
      rows: size.rows,
      env
    });
    const id = crypto.randomUUID();
    /** @type {import("./event-batch.cjs").EventBatch<{ data: string, start: number }>} */
    const output = coalesceOncePerFrame({
      send: (chunks) => {
        if (entry.state.kind === TERMINAL_STATE_KIND.closed) return;
        const start = chunks[0]?.start ?? entry.cursor;
        const data = chunks.map((chunk) => chunk.data).join("");
        send(owner, { type: "data", id, data, start, cursor: start + data.length });
      }
    });
    /** @type {TerminalEntry} */
    const entry = {
      id,
      owner,
      sessionId,
      cwd: realCwd,
      cols: size.cols,
      rows: size.rows,
      pty,
      replay: createReplayRing(),
      output,
      cursor: 0,
      state: { kind: "running" }
    };
    terminals.set(id, entry);
    pty.onData((data) => {
      if (entry.state.kind === TERMINAL_STATE_KIND.closed) return;
      output.push({ data, start: entry.cursor });
      entry.cursor += data.length;
      entry.replay.push(data);
    });
    pty.onExit(({ exitCode }) => {
      if (entry.state.kind !== TERMINAL_STATE_KIND.running) return;
      output.flush();
      entry.state = { kind: "exited", exitCode };
      send(owner, { type: "exit", id, exitCode });
    });
    return snapshot(entry);
  }

  /** @param {O} owner @param {unknown} sessionId */
  function list(owner, sessionId) {
    if (typeof sessionId !== "string" || sessionId.length < 1 || sessionId.length > 256)
      throw new Error("Invalid session ID");
    return [...terminals.values()]
      .filter((entry) => entry.owner === owner && entry.sessionId === sessionId)
      .map(snapshot);
  }

  /** @param {O} owner @param {unknown} id @param {unknown} data */
  function write(owner, id, data) {
    const entry = owned(owner, id);
    if (entry.state.kind !== TERMINAL_STATE_KIND.running) throw new Error("Terminal has exited");
    if (typeof data !== "string" || !data.length || data.length > MAX_WRITE)
      throw new Error("Invalid terminal input");
    entry.pty.write(data);
  }

  /** @param {O} owner @param {unknown} id @param {unknown} cols @param {unknown} rows */
  function resize(owner, id, cols, rows) {
    const entry = owned(owner, id);
    if (entry.state.kind !== TERMINAL_STATE_KIND.running) throw new Error("Terminal has exited");
    const size = dimensions(cols, rows);
    entry.pty.resize(size.cols, size.rows);
    entry.cols = size.cols;
    entry.rows = size.rows;
  }

  /** @param {O} owner @param {unknown} id */
  function close(owner, id) {
    if (typeof id !== "string" || !/^[0-9a-f-]{36}$/.test(id))
      throw new Error("Invalid terminal ID");
    const entry = terminals.get(id);
    if (!entry) return;
    if (entry.owner !== owner) throw new Error("Terminal unavailable");
    terminals.delete(id);
    const wasRunning = entry.state.kind === TERMINAL_STATE_KIND.running;
    entry.state = { kind: "closed" };
    if (wasRunning) entry.pty.kill();
  }

  /** @param {O} owner */
  function closeOwner(owner) {
    for (const entry of terminals.values()) {
      if (entry.owner === owner) close(owner, entry.id);
    }
  }

  function dispose() {
    for (const entry of terminals.values()) {
      const wasRunning = entry.state.kind === TERMINAL_STATE_KIND.running;
      entry.state = { kind: "closed" };
      if (wasRunning) entry.pty.kill();
    }
    terminals.clear();
  }

  /** @param {string} path */
  function setPath(path) {
    loginPath = path;
  }

  return { open, list, write, resize, close, closeOwner, dispose, setPath };
}

/** @param {unknown} cols @param {unknown} rows @returns {{ cols: number, rows: number }} */
function dimensions(cols, rows) {
  if (
    typeof cols !== "number" ||
    !Number.isInteger(cols) ||
    cols < 20 ||
    cols > 500 ||
    typeof rows !== "number" ||
    !Number.isInteger(rows) ||
    rows < 5 ||
    rows > 200
  )
    throw new Error("Invalid terminal dimensions");
  return { cols, rows };
}

module.exports = { createUserTerminalRegistry };
