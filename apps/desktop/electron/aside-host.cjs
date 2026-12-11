const path = require("node:path");
const os = require("node:os");
const fs = require("node:fs/promises");
const { randomUUID } = require("node:crypto");
const { spawn, execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { createInterface } = require("node:readline");
const { createAsideGestureEngine } = require("./aside-gestures.cjs");
const { ipcContract: ipc, defineHandlers } = require("./ipc-contract.cjs");
const { errorMessage, fieldOf, isRecord, parseJsonText } = require("./unknown.cjs");

const MAX_SIDE = 1280;
const WATCH_RESTART_MS = 5_000;
const CHUNK_BYTES = 2_400;
const DEFAULT_CHORD = "opt-cmd";
const VALID_CHORDS = new Set(["opt-cmd", "both-command", "ctrl-opt"]);
const DEFAULT_LANGUAGE = "auto";
const VALID_LANGUAGES = new Set(["auto", "en"]);

/** @param {string} pref @returns {string[]} */
function languagesForSetting(pref) {
  return pref === "en" ? ["en"] : [];
}

/** @typedef {"granted" | "denied" | "notDetermined" | "unavailable"} ScreenAccess */

/** @type {ReadonlyMap<string, ScreenAccess>} */
const SCREEN_ACCESS_BY_STATUS = new Map([
  ["granted", "granted"],
  ["denied", "denied"],
  ["restricted", "denied"],
  ["not-determined", "notDetermined"]
]);

/** @param {string} status @returns {ScreenAccess} */
function screenAccessOf(status) {
  return SCREEN_ACCESS_BY_STATUS.get(status) ?? "unavailable";
}

/** @param {string} file @param {string[]} args */
const run = (file, args) => promisify(execFile)(file, args, { timeout: 8_000, maxBuffer: 1 << 20 });

/** @param {string} msg */
const warn = (msg) => console.warn(`[arden aside] ${msg}`);

/**
 * @typedef {{
 *   kind: "window",
 *   windowId: number,
 *   appName: string,
 *   windowTitle: string
 * }} AsideFrontWindow
 */

/** @param {unknown} value @returns {AsideFrontWindow | undefined} */
function parseFrontWindow(value) {
  if (!isRecord(value) || fieldOf(value, "kind") !== "window") return undefined;
  const windowId = fieldOf(value, "windowId");
  const appName = fieldOf(value, "appName");
  const windowTitle = fieldOf(value, "windowTitle");
  if (typeof windowId !== "number" || !Number.isInteger(windowId) || windowId <= 0)
    return undefined;
  return {
    kind: "window",
    windowId,
    appName: typeof appName === "string" ? appName : "",
    windowTitle: typeof windowTitle === "string" ? windowTitle : ""
  };
}

const ASIDE_FITS = /** @type {const} */ (["compact", "collapsed", "open"]);

/** @param {unknown} value @returns {{ height: number, fit: (typeof ASIDE_FITS)[number] } | undefined} */
function asideFit(value) {
  if (!isRecord(value)) return undefined;
  const height = fieldOf(value, "height");
  const fit = ASIDE_FITS.find((candidate) => candidate === fieldOf(value, "fit"));
  if (typeof height !== "number" || !Number.isFinite(height) || fit === undefined) return undefined;
  return { height, fit };
}

/**
 * @param {{ ok: boolean, status: number, data: unknown, text?: string }} res
 * @param {string} fallback
 * @returns {string}
 */
function errorDetail(res, fallback) {
  if (isRecord(res.data)) {
    const candidate =
      fieldOf(res.data, "detail") ?? fieldOf(res.data, "message") ?? fieldOf(res.data, "error");
    if (typeof candidate === "string" && candidate.trim() !== "") return candidate.trim();
  }
  if (typeof res.text === "string" && res.text.trim() !== "") return res.text.trim();
  return fallback;
}

/** @param {Buffer} chunk @returns {number} */
function pcm16Rms(chunk) {
  const samples = Math.floor(chunk.length / 2);
  if (samples === 0) return 0;
  let sum = 0;
  for (let i = 0; i < samples; i += 1) {
    const sample = chunk.readInt16LE(i * 2) / 32768;
    sum += sample * sample;
  }
  return Math.sqrt(sum / samples);
}

/** @param {(batch: Buffer) => Promise<void>} sendBatch */
function createOrderedAudioSender(sendBatch) {
  /** @type {Buffer} */
  let pending = Buffer.alloc(0);
  let inFlight = false;
  let closed = false;
  /** @type {Array<() => void>} */
  const drainWaiters = [];

  const notifyDrain = () => {
    while (drainWaiters.length > 0) {
      const resolve = drainWaiters.shift();
      resolve?.();
    }
  };

  const pump = () => {
    if (closed || inFlight || pending.length < CHUNK_BYTES) {
      if (!inFlight) notifyDrain();
      return;
    }
    const batch = pending;
    pending = Buffer.alloc(0);
    inFlight = true;
    void sendBatch(batch)
      .catch(() => undefined)
      .finally(() => {
        inFlight = false;
        if (!closed && pending.length >= CHUNK_BYTES) {
          pump();
        } else {
          notifyDrain();
        }
      });
  };

  return {
    /** @param {Buffer} chunk */
    push(chunk) {
      if (closed || chunk.length === 0) return;
      pending = pending.length === 0 ? chunk : Buffer.concat([pending, chunk]);
      pump();
    },
    async flush() {
      if (closed) return;
      if (inFlight) {
        await new Promise((resolve) => drainWaiters.push(() => resolve(undefined)));
      }
      if (!closed && pending.length > 0) {
        const tail = pending;
        pending = Buffer.alloc(0);
        await sendBatch(tail).catch(() => undefined);
      }
    },
    close() {
      closed = true;
      pending = Buffer.alloc(0);
      notifyDrain();
    }
  };
}

/**
 * @param {{
 *   app: Pick<import("electron").App, "isPackaged">,
 *   systemPreferences: Pick<import("electron").SystemPreferences, "getMediaAccessStatus" | "askForMediaAccess">,
 *   localService: {
 *     request: (input: { path: string, method?: string, body?: string, timeout?: number }) => Promise<{ ok: boolean, status: number, data: unknown, text?: string }>,
 *     openStream?: (requestPath: string, options?: { signal?: AbortSignal }) => Promise<Response | null>
 *   },
 *   asideWindow: {
 *     present: (payload: Record<string, unknown>, options?: { focus?: boolean }) => void,
 *     emit?: (payload: Record<string, unknown>) => void,
 *     resize?: (input: { height: number, fit: "compact" | "collapsed" | "open" }) => void,
 *     isVisible?: () => boolean,
 *     isFocused?: () => boolean,
 *     getWindowId?: () => number | undefined,
 *     hide: () => void,
 *     openChat: (sessionId: string) => void
 *   },
 *   tray?: {
 *     setAside: (info: {
 *       state: "off" | "listening" | "stopped",
 *       muted: boolean,
 *       hasLastAnswer: boolean,
 *       onAsk: () => void,
 *       onStartListen: () => void,
 *       onToggleMute: () => void,
 *       onStop: () => void,
 *       onFinish: (action: "save" | "resume" | "discard") => void,
 *       onShowLast: () => void
 *     }) => void
 *   }
 * }} deps
 */
function createAsideHost({ app, systemPreferences, localService, asideWindow, tray }) {
  const { nativeHelper } = require("./native-helpers.ts");
  const binary = nativeHelper("aside-capture", { packaged: app.isPackaged });

  /**
   * @param {string} requestPath
   * @param {"GET" | "POST" | "PUT" | "DELETE"} method
   * @param {unknown} [payload]
   * @param {number} [timeout]
   */
  const requestJson = (requestPath, method, payload, timeout) =>
    localService.request({
      path: requestPath,
      method,
      ...(payload !== undefined ? { body: JSON.stringify(payload) } : {}),
      ...(timeout !== undefined ? { timeout } : {})
    });

  /** @type {import("node:child_process").ChildProcess | undefined} */
  let watcher;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let restartTimer;
  /** @type {import("node:child_process").ChildProcess | undefined} */
  let micProc;
  /** @type {import("node:child_process").ChildProcess | undefined} */
  let systemProc;
  /** @type {ReturnType<typeof createOrderedAudioSender> | undefined} */
  let micSender;
  /** @type {ReturnType<typeof createOrderedAudioSender> | undefined} */
  let systemSender;
  /** @type {import("node:child_process").ChildProcess | undefined} */
  let holdProc;
  /** @type {ReturnType<typeof createOrderedAudioSender> | undefined} */
  let holdSender;
  let holdBytes = 0;
  /** @type {Promise<{ app_name?: string, window_title?: string, image?: { media_type: "image/jpeg", data: string } }> | undefined} */
  let holdScreenPromise;
  /** @type {Promise<{ ok: boolean, status: number, data: unknown, text?: string }> | undefined} */
  let holdStartPromise;
  let holdSeq = 0;
  let screenSeq = 0;
  let listenSeq = 0;

  /** @type {AbortController | undefined} */
  let eventsAbort;
  let eventsRunning = false;

  let disposed = false;
  let chord = DEFAULT_CHORD;
  let language = DEFAULT_LANGUAGE;
  /** @type {"off" | "listening" | "stopped"} */
  let listenState = "off";
  /** @type {"mic" | "both"} */
  let lastMode = "both";
  let muted = false;
  let lastApp = "";
  let lastTitle = "";
  /** @type {number | undefined} */
  let lastExternalPid;
  /** @type {unknown} */
  let lastAnswerResult;
  /** @type {ReturnType<typeof setInterval> | undefined} */
  let windowPollTimer;
  let lastLevelAt = 0;
  let peakMeRms = 0;
  let peakThemRms = 0;

  /** @param {"me" | "them"} channel @param {Buffer} chunk */
  const emitLevel = (channel, chunk) => {
    const rms = pcm16Rms(chunk);
    if (channel === "me") {
      if (rms > peakMeRms) peakMeRms = rms;
    } else if (rms > peakThemRms) {
      peakThemRms = rms;
    }
    const nowMs = Date.now();
    if (nowMs - lastLevelAt < 33) return;
    lastLevelAt = nowMs;
    const me = peakMeRms;
    const them = peakThemRms;
    peakMeRms = 0;
    peakThemRms = 0;
    asideWindow.emit?.({ kind: "level", rms: Math.max(me, them), me, them });
  };

  /** @param {Record<string, unknown>} payload @param {{ focus?: boolean }} [options] */
  const presentCapsule = (payload, options = {}) => {
    asideWindow.present(payload, options);
  };

  const ensureEventsStream = () => {
    const openStream = localService.openStream;
    if (disposed || eventsRunning || typeof openStream !== "function") return;
    eventsRunning = true;
    const controller = new AbortController();
    eventsAbort = controller;
    void (async () => {
      try {
        const res = await openStream("/aside/events", { signal: controller.signal });
        if (!res || !res.body) return;
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        while (!disposed && !controller.signal.aborted) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const frames = buffer.split("\n\n");
          buffer = frames.pop() ?? "";
          for (const frame of frames) {
            const lines = frame.split("\n");
            let dataLine = "";
            for (const line of lines) {
              if (line.startsWith("data:")) {
                dataLine += line.slice(5).trim();
              }
            }
            if (!dataLine) continue;
            const parsed = parseJsonText(dataLine);
            if (!isRecord(parsed)) continue;
            const kind = fieldOf(parsed, "kind");
            if (
              kind === "vad" ||
              kind === "transcript" ||
              kind === "hold-transcript" ||
              kind === "answer-delta"
            ) {
              asideWindow.emit?.(parsed);
            }
          }
        }
      } catch {
      } finally {
        if (eventsAbort === controller) {
          eventsAbort = undefined;
          eventsRunning = false;
        }
      }
    })();
  };

  const stopEventsStream = () => {
    eventsRunning = false;
    eventsAbort?.abort();
    eventsAbort = undefined;
  };

  /** @returns {Promise<boolean>} */
  const ensureMicAccess = async () => {
    const status = systemPreferences.getMediaAccessStatus("microphone");
    if (status === "granted") return true;
    if (status === "not-determined") {
      try {
        return await systemPreferences.askForMediaAccess("microphone");
      } catch {
        return false;
      }
    }
    return false;
  };

  /** @returns {Promise<AsideFrontWindow | undefined>} */
  const readFrontWindow = async () => {
    try {
      const asideId = asideWindow.getWindowId?.();
      const args = ["--front-window"];
      if (typeof asideId === "number" && Number.isInteger(asideId) && asideId > 0) {
        args.push("--exclude-window-id", String(asideId));
      }
      if (lastExternalPid !== undefined) {
        args.push("--prefer-pid", String(lastExternalPid));
      }
      const { stdout } = await run(binary, args);
      const parsed = parseFrontWindow(parseJsonText(stdout));
      if (parsed) {
        lastApp = parsed.appName;
        lastTitle = parsed.windowTitle;
      }
      return parsed;
    } catch {
      return undefined;
    }
  };

  /**
   * @returns {Promise<{
   *   app_name?: string,
   *   window_title?: string,
   *   image?: { media_type: "image/jpeg", data: string }
   * }>}
   */
  const captureScreen = async () => {
    const win = await readFrontWindow();
    if (!win) return {};
    const meta = {
      ...(win.appName ? { app_name: win.appName } : {}),
      ...(win.windowTitle ? { window_title: win.windowTitle } : {})
    };
    const file = path.join(os.tmpdir(), `arden-aside-${randomUUID()}.jpg`);
    try {
      const args = ["-x", "-l", String(win.windowId), "-t", "jpg", file];
      await run("/usr/sbin/screencapture", args);
      await run("/usr/bin/sips", ["-Z", String(MAX_SIDE), file]).catch(() => undefined);
      const data = (await fs.readFile(file)).toString("base64");
      return { ...meta, image: { media_type: "image/jpeg", data } };
    } catch {
      return meta;
    } finally {
      await fs.rm(file, { force: true }).catch(() => undefined);
    }
  };

  const stopAudioProcs = () => {
    if (windowPollTimer !== undefined) {
      clearInterval(windowPollTimer);
      windowPollTimer = undefined;
    }
    micSender?.close();
    systemSender?.close();
    micSender = undefined;
    systemSender = undefined;
    for (const proc of [micProc, systemProc]) {
      if (proc) {
        proc.stdin?.end();
        proc.kill();
      }
    }
    micProc = undefined;
    systemProc = undefined;
  };

  const openAskBar = () => {
    ensureEventsStream();
    if (asideWindow.isVisible?.() && asideWindow.isFocused?.() && listenState !== "stopped") {
      asideWindow.emit?.({ kind: "toggle-close" });
      return;
    }
    const seq = ++screenSeq;
    presentCapsule(
      {
        kind: "tap",
        listenState,
        mode: lastMode,
        screenAvailable: screenAccess() === "granted"
      },
      { focus: true }
    );
    void captureScreen().then((screen) => {
      if (seq === screenSeq) {
        asideWindow.emit?.({ kind: "screen-ready", screen });
      }
    });
  };

  /** @param {boolean} next */
  const setMuted = (next) => {
    muted = next;
    if (muted) {
      peakMeRms = 0;
      peakThemRms = 0;
      asideWindow.emit?.({ kind: "level", rms: 0, me: 0, them: 0 });
      asideWindow.emit?.({ kind: "vad", channel: "me", active: false, prob: 0 });
      asideWindow.emit?.({ kind: "vad", channel: "them", active: false, prob: 0 });
    }
    asideWindow.emit?.({ kind: "muted", muted });
    syncTray();
    return muted;
  };

  const syncTray = () => {
    tray?.setAside({
      state: listenState,
      muted,
      hasLastAnswer: lastAnswerResult !== undefined,
      onAsk: openAskBar,
      onStartListen: () => void startListen({}),
      onToggleMute: () => setMuted(!muted),
      onStop: () => void stopListen(),
      onFinish: (action) => void finishListen(action),
      onShowLast: () => {
        if (lastAnswerResult !== undefined) {
          presentCapsule({ kind: "answer", result: lastAnswerResult }, { focus: true });
        }
      }
    });
  };

  /** @param {"me" | "them"} channel */
  const spawnAudioStream = (channel) => {
    const flag = channel === "me" ? "--mic" : "--system";
    const proc = spawn(binary, [flag], { stdio: ["pipe", "pipe", "pipe"] });
    const sender = createOrderedAudioSender(async (batch) => {
      if (listenState !== "listening") return;
      await requestJson(
        "/aside/listen/audio",
        "POST",
        {
          channel,
          pcm_base64: batch.toString("base64"),
          sample_rate: 24000,
          app_name: lastApp,
          window_title: lastTitle
        },
        5_000
      );
    });
    if (channel === "me") micSender = sender;
    else systemSender = sender;

    proc.stdout?.on("data", (chunk) => {
      if (listenState !== "listening" || muted) return;
      emitLevel(channel, chunk);
      sender.push(chunk);
    });

    proc.stderr?.on("data", (chunk) => {
      const msg = String(chunk).trim();
      if (msg && listenState === "listening") {
        warn(`${channel} stream: ${msg}`);
        if (channel === "me") {
          presentCapsule({ kind: "error", message: msg }, { focus: false });
        }
      }
    });

    proc.on("exit", (code) => {
      if (listenState === "listening" && code !== 0 && code !== null) {
        if (channel === "me") {
          presentCapsule(
            { kind: "error", message: "Microphone stream stopped." },
            { focus: false }
          );
        } else {
          warn(`them stream exited (${code}); continuing with microphone`);
        }
      }
    });

    return proc;
  };

  /** @param {{ mode?: "mic" | "both", note?: string }} input */
  const startListen = async (input = {}) => {
    const seq = ++listenSeq;
    ensureEventsStream();
    muted = false;
    const mode = input.mode ?? "both";
    lastMode = mode;
    presentCapsule({ kind: "listen-started", mode }, { focus: false });
    if (!(await ensureMicAccess())) {
      if (seq !== listenSeq) return { ok: false, cancelled: true };
      const message = "Allow Microphone access in System Settings to listen.";
      presentCapsule({ kind: "error", message }, { focus: false });
      return { ok: false, error: message };
    }
    if (seq !== listenSeq) return { ok: false, cancelled: true };
    const res = await requestJson(
      "/aside/listen/start",
      "POST",
      {
        mode,
        note: input.note ?? "",
        languages: languagesForSetting(language)
      },
      15_000
    );
    if (seq !== listenSeq) {
      if (res.ok) {
        void requestJson("/aside/listen/finish", "POST", {
          action: "discard",
          languages: []
        }).catch(() => undefined);
      }
      return { ok: false, cancelled: true };
    }
    if (!res.ok) {
      const detail = errorDetail(res, "Could not start listening.");
      presentCapsule({ kind: "error", message: detail }, { focus: false });
      return { ok: false, error: detail };
    }

    stopAudioProcs();
    listenState = "listening";
    micProc = spawnAudioStream("me");
    if (mode === "both") {
      systemProc = spawnAudioStream("them");
    }
    void readFrontWindow();
    windowPollTimer = setInterval(() => void readFrontWindow(), 4_000);
    syncTray();
    return { ok: true, status: res.data };
  };

  const stopListen = async () => {
    listenSeq += 1;
    muted = false;
    if (windowPollTimer !== undefined) {
      clearInterval(windowPollTimer);
      windowPollTimer = undefined;
    }
    for (const proc of [micProc, systemProc]) {
      if (proc) {
        proc.stdin?.end();
        proc.kill();
      }
    }
    micProc = undefined;
    systemProc = undefined;
    const pendingMic = micSender;
    const pendingSys = systemSender;
    micSender = undefined;
    systemSender = undefined;
    if (listenState !== "listening") {
      pendingMic?.close();
      pendingSys?.close();
      asideWindow.hide();
      return { ok: true };
    }
    await Promise.all([pendingMic?.flush(), pendingSys?.flush()]).catch(() => undefined);
    pendingMic?.close();
    pendingSys?.close();
    listenState = "stopped";
    const res = await requestJson("/aside/listen/stop", "POST", undefined, 10_000);
    syncTray();
    presentCapsule({ kind: "listen-stopped", stop: res.data }, { focus: true });
    return { ok: res.ok, data: res.data };
  };

  /** @param {"save" | "resume" | "discard"} action */
  const finishListen = async (action) => {
    const res = await requestJson(
      "/aside/listen/finish",
      "POST",
      { action, languages: languagesForSetting(language) },
      30_000
    );
    if (action === "resume") {
      if (res.ok) {
        ensureEventsStream();
        listenState = "listening";
        micProc = spawnAudioStream("me");
        if (lastMode === "both") systemProc = spawnAudioStream("them");
        windowPollTimer = setInterval(() => void readFrontWindow(), 4_000);
        syncTray();
        presentCapsule({ kind: "listen-resumed", mode: lastMode }, { focus: false });
        return { ok: true, data: res.data };
      }
      const detail = errorDetail(res, "Could not resume listening.");
      presentCapsule({ kind: "error", message: detail }, { focus: false });
      return { ok: false, error: detail, data: res.data };
    }
    stopAudioProcs();
    listenState = "off";
    lastAnswerResult = undefined;
    syncTray();
    asideWindow.hide();
    return { ok: res.ok, data: res.data };
  };

  const stopHoldProc = () => {
    const proc = holdProc;
    holdProc = undefined;
    if (proc) {
      proc.stdin?.end();
      proc.kill();
    }
  };

  const gestures = createAsideGestureEngine({
    onTap: openAskBar,
    onHoldStart: () => {
      const seq = ++holdSeq;
      ensureEventsStream();
      holdBytes = 0;
      holdScreenPromise = captureScreen();
      presentCapsule({ kind: "hold-start" }, { focus: false });
      void ensureMicAccess().then((granted) => {
        if (seq !== holdSeq) return;
        if (!granted) {
          presentCapsule(
            { kind: "error", message: "Allow Microphone access in System Settings." },
            { focus: false }
          );
          return;
        }
        stopHoldProc();
        holdSender?.close();
        holdStartPromise = requestJson(
          "/aside/hold/start",
          "POST",
          { languages: languagesForSetting(language) },
          10_000
        );
        const sender = createOrderedAudioSender(async (batch) => {
          await holdStartPromise;
          if (seq !== holdSeq) return;
          await requestJson(
            "/aside/hold/audio",
            "POST",
            {
              pcm_base64: batch.toString("base64"),
              sample_rate: 24000
            },
            5_000
          );
        });
        holdSender = sender;
        holdProc = spawn(binary, ["--mic"], { stdio: ["pipe", "pipe", "ignore"] });
        holdProc.stdout?.on("data", (chunk) => {
          holdBytes += chunk.length;
          emitLevel("me", chunk);
          sender.push(chunk);
        });
      });
    },
    onHoldEnd: () => {
      const seq = holdSeq;
      stopHoldProc();
      const sender = holdSender;
      holdSender = undefined;
      const bytes = holdBytes;
      holdBytes = 0;
      /** @type {Promise<{ app_name?: string, window_title?: string, image?: { media_type: "image/jpeg", data: string } }>} */
      const screenPromise = holdScreenPromise ?? Promise.resolve({});
      holdScreenPromise = undefined;
      /** @type {Promise<{ ok: boolean, status: number, data: unknown, text?: string }>} */
      const startPromise =
        holdStartPromise ?? Promise.resolve({ ok: false, status: 503, data: undefined });
      holdStartPromise = undefined;

      if (bytes < 4_800) {
        sender?.close();
        void requestJson("/aside/hold/cancel", "POST").catch(() => undefined);
        if (listenState === "listening") {
          presentCapsule({ kind: "listen-started", mode: lastMode }, { focus: false });
        } else {
          asideWindow.hide();
        }
        return;
      }

      presentCapsule({ kind: "thinking" }, { focus: false });
      void (async () => {
        const [startRes, screen] = await Promise.all([
          startPromise,
          screenPromise,
          sender ? sender.flush() : Promise.resolve()
        ]);
        sender?.close();
        if (seq !== holdSeq) return;
        if (!startRes.ok) {
          presentCapsule(
            {
              kind: "error",
              message: errorDetail(startRes, "Could not start voice transcription.")
            },
            { focus: false }
          );
          return;
        }
        const res = await requestJson(
          "/aside/hold/commit",
          "POST",
          {
            image: screen.image
              ? {
                  kind: "image",
                  media_type: screen.image.media_type,
                  data: screen.image.data
                }
              : { kind: "none" },
            app_name: screen.app_name ?? "",
            window_title: screen.window_title ?? "",
            handoff: false
          },
          60_000
        );
        if (seq !== holdSeq) return;
        if (!res.ok) {
          presentCapsule(
            { kind: "error", message: errorDetail(res, "Could not answer voice ask.") },
            { focus: false }
          );
          return;
        }
        lastAnswerResult = res.data;
        syncTray();
        presentCapsule({ kind: "answer", result: res.data }, { focus: true });
      })();
    }
  });

  const watch = () => {
    if (disposed || watcher) return;
    syncTray();
    const child = spawn(binary, ["--watch", "--chord", chord], {
      stdio: ["pipe", "pipe", "ignore"]
    });
    watcher = child;
    let ready = false;
    if (child.stdout) {
      createInterface({ input: child.stdout }).on("line", (line) => {
        const word = line.trim();
        if (word === "ready") ready = true;
        else if (word === "down" || word === "up" || word === "cancel") gestures.handle(word);
        else if (word.startsWith("app ")) {
          const pid = Number.parseInt(word.slice(4), 10);
          if (Number.isInteger(pid) && pid > 0) lastExternalPid = pid;
        } else if (word === "unavailable") warn("modifier monitor unavailable");
      });
    }
    child.on("error", (err) => warn(`helper failed: ${errorMessage(err)}`));
    child.on("exit", () => {
      if (watcher !== child) return;
      watcher = undefined;
      if (disposed || !ready) return;
      restartTimer = setTimeout(watch, WATCH_RESTART_MS);
    });
  };

  const stopWatcher = () => {
    if (restartTimer !== undefined) {
      clearTimeout(restartTimer);
      restartTimer = undefined;
    }
    const child = watcher;
    watcher = undefined;
    child?.stdin?.end();
    child?.kill();
  };

  /** @param {string} next */
  const setChord = (next) => {
    if (!VALID_CHORDS.has(next)) return false;
    if (next === chord && watcher) return true;
    chord = next;
    stopWatcher();
    watch();
    return true;
  };

  /** @param {string} next */
  const setLanguage = (next) => {
    if (!VALID_LANGUAGES.has(next)) return false;
    language = next;
    return true;
  };

  /** @returns {ScreenAccess} */
  const screenAccess = () => screenAccessOf(systemPreferences.getMediaAccessStatus("screen"));

  /** @returns {Promise<ScreenAccess>} */
  const requestScreenAccess = async () => {
    try {
      await run(binary, ["--request-screen-access"]);
    } catch (error) {
      warn(`screen access request failed: ${errorMessage(error)}`);
    }
    return screenAccess();
  };

  return {
    start: watch,
    screenAccess,
    requestScreenAccess,
    noteAppWindowFocus: () => {
      lastExternalPid = undefined;
    },
    stopListenOnSleep: () => {
      if (listenState === "listening") void stopListen();
    },
    /** @param {import("./ipc-contract-types.cjs").IpcHandlerRegistry<import("electron").IpcMainInvokeEvent, import("electron").IpcMainEvent>} ipcMain @param {import("./ipc-contract-types.cjs").TrustPolicies<typeof ipc.aside>} trust */
    registerIpc(ipcMain, trust) {
      defineHandlers(
        ipcMain,
        ipc.aside,
        {
          status: async () => {
            const res = await requestJson("/aside/status", "GET");
            return res.ok ? res.data : { state: "off", has_api_key: false };
          },
          start: (_event, input) => {
            const payload = isRecord(input)
              ? {
                  mode:
                    fieldOf(input, "mode") === "both"
                      ? /** @type {"both"} */ ("both")
                      : /** @type {"mic"} */ ("mic"),
                  ...(typeof fieldOf(input, "note") === "string"
                    ? { note: /** @type {string} */ (fieldOf(input, "note")) }
                    : {})
                }
              : {};
            return startListen(payload);
          },
          stop: () => stopListen(),
          finish: (_event, action) => {
            const act =
              action === "save" || action === "resume" || action === "discard" ? action : "discard";
            return finishListen(act);
          },
          ask: async (_event, input) => {
            ensureEventsStream();
            const raw = isRecord(input) ? input : {};
            const wantLiveCapture = fieldOf(raw, "capture_screen") === true;
            const seq = wantLiveCapture ? ++screenSeq : screenSeq;
            const liveScreen = wantLiveCapture ? await captureScreen() : undefined;
            if (wantLiveCapture && liveScreen !== undefined && seq === screenSeq) {
              asideWindow.emit?.({ kind: "screen-ready", screen: liveScreen });
            }
            const rawImage = wantLiveCapture ? liveScreen?.image : fieldOf(raw, "image");
            const mediaType = isRecord(rawImage) ? fieldOf(rawImage, "media_type") : undefined;
            const imageData = isRecord(rawImage) ? fieldOf(rawImage, "data") : undefined;
            const image =
              (mediaType === "image/jpeg" || mediaType === "image/png") &&
              typeof imageData === "string" &&
              imageData.length > 0
                ? { kind: "image", media_type: mediaType, data: imageData }
                : { kind: "none" };
            let appName = "";
            if (wantLiveCapture) appName = liveScreen?.app_name ?? "";
            else if (typeof fieldOf(raw, "app_name") === "string")
              appName = /** @type {string} */ (fieldOf(raw, "app_name"));
            let windowTitle = "";
            if (wantLiveCapture) windowTitle = liveScreen?.window_title ?? "";
            else if (typeof fieldOf(raw, "window_title") === "string")
              windowTitle = /** @type {string} */ (fieldOf(raw, "window_title"));
            const body = {
              prompt: typeof fieldOf(raw, "prompt") === "string" ? fieldOf(raw, "prompt") : "",
              image,
              app_name: appName,
              window_title: windowTitle,
              handoff: fieldOf(raw, "handoff") === true
            };
            const res = await requestJson("/aside/ask", "POST", body, 60_000);
            if (res.ok) {
              const handedOff = isRecord(res.data) && fieldOf(res.data, "handed_off") === true;
              const session = isRecord(res.data) ? fieldOf(res.data, "session") : undefined;
              const sessionId =
                isRecord(session) &&
                fieldOf(session, "kind") === "session" &&
                typeof fieldOf(session, "session_id") === "string"
                  ? /** @type {string} */ (fieldOf(session, "session_id"))
                  : undefined;
              if (handedOff) {
                lastAnswerResult = undefined;
                syncTray();
                asideWindow.hide();
                if (sessionId !== undefined) asideWindow.openChat(sessionId);
              } else {
                lastAnswerResult = res.data;
                syncTray();
              }
            }
            return {
              ok: res.ok,
              data: res.data,
              ...(res.ok ? {} : { error: errorDetail(res, "Could not get an answer.") })
            };
          },
          handoff: async (_event, prompt) => {
            const res = await requestJson(
              "/aside/handoff",
              "POST",
              { prompt: typeof prompt === "string" ? prompt : "" },
              60_000
            );
            if (res.ok) {
              lastAnswerResult = undefined;
              syncTray();
              asideWindow.hide();
              const session = isRecord(res.data) ? fieldOf(res.data, "session") : undefined;
              const sessionId =
                isRecord(session) &&
                fieldOf(session, "kind") === "session" &&
                typeof fieldOf(session, "session_id") === "string"
                  ? /** @type {string} */ (fieldOf(session, "session_id"))
                  : undefined;
              if (sessionId !== undefined) asideWindow.openChat(sessionId);
            }
            return {
              ok: res.ok,
              data: res.data,
              ...(res.ok ? {} : { error: errorDetail(res, "Could not hand off to Main.") })
            };
          },
          reset: async () => {
            const res = await requestJson("/aside/reset", "POST");
            if (res.ok) {
              lastAnswerResult = undefined;
              syncTray();
            }
            return res.ok;
          },
          setChord: (_event, next) => typeof next === "string" && setChord(next),
          setLanguage: (_event, next) => typeof next === "string" && setLanguage(next),
          setMuted: (_event, next) => setMuted(next === true),
          resize: (_event, input) => {
            const fit = asideFit(input);
            if (fit !== undefined) asideWindow.resize?.(fit);
          },
          captureScreen: () => captureScreen(),
          close: () => {
            if (listenState === "listening") {
              presentCapsule({ kind: "listen-started", mode: lastMode }, { focus: false });
            } else {
              asideWindow.hide();
            }
          },
          openChat: (_event, sessionId) => {
            if (typeof sessionId === "string" && sessionId.length > 0) {
              asideWindow.openChat(sessionId);
            }
          }
        },
        trust
      );
    },
    dispose() {
      disposed = true;
      gestures.dispose();
      stopWatcher();
      stopEventsStream();
      holdSender?.close();
      stopHoldProc();
      stopAudioProcs();
    }
  };
}

module.exports = { createAsideHost, screenAccessOf };
