const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { execFile } = require("node:child_process");
const { ipcContract: ipc, defineHandlers } = require("./ipc-contract.cjs");
const { fieldOf, isRecord, parseJsonText } = require("./unknown.cjs");

const SPEECH_FAILURE_KIND = Object.freeze({
  unavailable: "unavailable",
  denied: "denied",
  failed: "failed"
});
/** @type {ReadonlySet<unknown>} */
const SPEECH_FAILURE_KINDS = new Set(Object.values(SPEECH_FAILURE_KIND));
const SPEECH_MODE = Object.freeze({ prepare: "prepare", transcribe: "transcribe" });
const WAV_TAG = Object.freeze({ riff: "RIFF", wave: "WAVE" });

/**
 * @typedef {(typeof SPEECH_FAILURE_KIND)[keyof typeof SPEECH_FAILURE_KIND]} SpeechFailureKind
 * @typedef {{ kind: "ready", locale: string }
 *   | { kind: "text", text: string, locale: string }
 *   | { kind: SpeechFailureKind, message: string }} SpeechResult
 */

const MAX_WAV_BYTES = 64 * 1024 * 1024;
const PREPARE_TIMEOUT_MS = 10 * 60_000;
const TRANSCRIBE_TIMEOUT_MS = 5 * 60_000;

/**
 * @param {unknown} value
 * @returns {value is SpeechFailureKind}
 */
function isSpeechFailureKind(value) {
  return SPEECH_FAILURE_KINDS.has(value);
}

/**
 * @param {string} stdout
 * @param {(typeof SPEECH_MODE)[keyof typeof SPEECH_MODE]} mode
 * @returns {SpeechResult}
 */
function parseSpeechOutput(stdout, mode) {
  const line = stdout.trim().split("\n").at(-1) ?? "";
  /** @type {unknown} */
  let value;
  try {
    value = parseJsonText(line);
  } catch {
    return { kind: "failed", message: "The speech helper gave no answer." };
  }
  if (!isRecord(value)) return { kind: "failed", message: "The speech helper gave no answer." };
  const error = fieldOf(value, "error");
  const message = fieldOf(value, "message");
  if (isSpeechFailureKind(error))
    return { kind: error, message: typeof message === "string" ? message : "" };
  const locale = fieldOf(value, "locale");
  const text = fieldOf(value, "text");
  if (typeof locale !== "string")
    return { kind: "failed", message: "The speech helper gave no answer." };
  if (mode === SPEECH_MODE.prepare) return { kind: "ready", locale };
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
  return tag(0) === WAV_TAG.riff && tag(8) === WAV_TAG.wave ? value : undefined;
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
  /** @returns {Promise<SpeechResult>} */
  const prepare = async () => {
    return parseSpeechOutput(
      await run(binary, ["--prepare"], PREPARE_TIMEOUT_MS),
      SPEECH_MODE.prepare
    );
  };

  /** @param {unknown} value @returns {Promise<SpeechResult>} */
  const transcribe = async (value) => {
    const bytes = wavBytes(value);
    if (bytes === undefined) return { kind: "failed", message: "The recording is not a WAV file." };
    const file = path.join(os.tmpdir(), `arden-dictation-${randomUUID()}.wav`);
    await fs.writeFile(file, bytes, { mode: 0o600 });
    try {
      return parseSpeechOutput(
        await run(binary, ["--transcribe", file], TRANSCRIBE_TIMEOUT_MS),
        SPEECH_MODE.transcribe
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
