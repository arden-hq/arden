const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { execFile } = require("node:child_process");
const { ipcContract: ipc, defineHandlers } = require("./ipc-contract.cjs");
const { fieldOf, isRecord } = require("./unknown.cjs");

/**
 * @typedef {"unavailable" | "denied" | "failed"} SpeechFailureKind
 * @typedef {{ kind: "ready", locale: string }
 *   | { kind: "text", text: string, locale: string }
 *   | { kind: SpeechFailureKind, message: string }} SpeechResult
 */

const MAX_WAV_BYTES = 64 * 1024 * 1024;
const PREPARE_TIMEOUT_MS = 10 * 60_000;
const TRANSCRIBE_TIMEOUT_MS = 5 * 60_000;

/**
 * @param {string} stdout
 * @param {"prepare" | "transcribe"} mode
 * @returns {SpeechResult}
 */
function parseSpeechOutput(stdout, mode) {
  const line = stdout.trim().split("\n").at(-1) ?? "";
  /** @type {unknown} */
  let value;
  try {
    value = JSON.parse(line);
  } catch {
    return { kind: "failed", message: "The speech helper gave no answer." };
  }
  if (!isRecord(value)) return { kind: "failed", message: "The speech helper gave no answer." };
  const error = fieldOf(value, "error");
  const message = fieldOf(value, "message");
  if (error === "unavailable" || error === "denied" || error === "failed")
    return { kind: error, message: typeof message === "string" ? message : "" };
  const locale = fieldOf(value, "locale");
  const text = fieldOf(value, "text");
  if (typeof locale !== "string")
    return { kind: "failed", message: "The speech helper gave no answer." };
  if (mode === "prepare") return { kind: "ready", locale };
  if (typeof text !== "string")
    return { kind: "failed", message: "The speech helper gave no text." };
  return { kind: "text", text, locale };
}

/** @param {unknown} value */
function wavBytes(value) {
  if (!(value instanceof Uint8Array) || value.byteLength < 44 || value.byteLength > MAX_WAV_BYTES)
    return undefined;
  const tag = (/** @type {number} */ offset) =>
    String.fromCharCode(...value.subarray(offset, offset + 4));
  return tag(0) === "RIFF" && tag(8) === "WAVE" ? value : undefined;
}

/**
 * @param {{
 *   binary: string
 * }} options
 */
function createSpeechToText({ binary }) {
  /** @param {string} file @param {string[]} args @param {number} timeout @returns {Promise<string>} */
  const run = (file, args, timeout) =>
    new Promise((resolve) => {
      execFile(file, args, { timeout, maxBuffer: 4 << 20 }, (_error, stdout) =>
        resolve(String(stdout))
      );
    });
  const unavailable = /** @type {SpeechResult} */ ({
    kind: "unavailable",
    message: "Speech recognition needs macOS."
  });

  /** @returns {Promise<SpeechResult>} */
  const prepare = async () => {
    if (process.platform !== "darwin") return unavailable;
    return parseSpeechOutput(await run(binary, ["--prepare"], PREPARE_TIMEOUT_MS), "prepare");
  };

  /** @param {unknown} value @returns {Promise<SpeechResult>} */
  const transcribe = async (value) => {
    if (process.platform !== "darwin") return unavailable;
    const bytes = wavBytes(value);
    if (bytes === undefined) return { kind: "failed", message: "The recording is not a WAV file." };
    const file = path.join(os.tmpdir(), `arden-dictation-${randomUUID()}.wav`);
    await fs.writeFile(file, bytes, { mode: 0o600 });
    try {
      return parseSpeechOutput(
        await run(binary, ["--transcribe", file], TRANSCRIBE_TIMEOUT_MS),
        "transcribe"
      );
    } finally {
      await fs.rm(file, { force: true });
    }
  };

  return {
    prepare,
    transcribe,
    /** @param {import("electron").IpcMain} ipcMain @param {import("./ipc-contract-types.cjs").TrustPolicies<typeof ipc.speech>} trust */
    registerIpc(ipcMain, trust) {
      defineHandlers(
        ipcMain,
        ipc.speech,
        { prepare: () => prepare(), transcribe: (_event, value) => transcribe(value) },
        trust
      );
    }
  };
}

module.exports = { createSpeechToText };
