const fs = require("node:fs/promises");
const path = require("node:path");
const { backoffDelayMs, resolveArdenDir, writeAtomic } = require("./vendor/std.cjs");
const { ipcContract, defineHandlers, mainFrameTrust } = require("./ipc-contract.cjs");
const { fieldOf, isOneOf, isRecord, parseJsonText, readJsonBody } = require("./unknown.cjs");
const { isMissingFile } = require("./errno-values.cjs");
const {
  mergeProblemLogs,
  normalizeProblem,
  readProblemLog,
  systemName
} = require("./problem-report.cjs");

const ENDPOINT = "https://arden-website-rosy.vercel.app/api/feedback";
const FEEDBACK_CATEGORY = Object.freeze({ general: "general", bug: "bug", idea: "idea" });
const FEEDBACK_CATEGORIES = new Set(Object.values(FEEDBACK_CATEGORY));
const FEEDBACK_REGION_KIND = Object.freeze({ point: "point", area: "area" });
const FEEDBACK_REGION_KINDS = new Set(Object.values(FEEDBACK_REGION_KIND));
const FEEDBACK_STATUS = Object.freeze({ pending: "pending", sent: "sent" });
const RECEIPT_STATUS = Object.freeze({ received: "received" });
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;

/** @typedef {{ kind: "point", x: number, y: number } | { kind: "area", x: number, y: number, width: number, height: number }} FeedbackRegion */
/** @typedef {{ screenshot: number, comment: string, region?: FeedbackRegion }} FeedbackAnnotation */
/**
 * @typedef {{
 *   id: string,
 *   comment: string,
 *   email: string,
 *   category: "general" | "bug" | "idea",
 *   screenshots: string[],
 *   annotations: FeedbackAnnotation[],
 *   withDiagnostics: boolean,
 *   problem?: import("./problem-report.cjs").ProblemAttachment,
 * }} FeedbackReport
 */
/** @typedef {{ id: string, comment: string, createdAt: string, status: "pending" | "sent", payload?: unknown }} FeedbackEntry */
/** @typedef {(url: string, init: RequestInit) => Promise<Response>} FetchLike */

/** @param {{ status: FeedbackEntry["status"] }} entry @returns {boolean} */
function isPending(entry) {
  return entry.status === FEEDBACK_STATUS.pending;
}

/** @param {{ status: FeedbackEntry["status"] }} entry @returns {boolean} */
function isSent(entry) {
  return entry.status === FEEDBACK_STATUS.sent;
}

/** @param {unknown} value @returns {value is number} */
function isUnitFraction(value) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1;
}

/** @param {unknown} image @returns {image is string} */
function isScreenshot(image) {
  return (
    typeof image === "string" &&
    image.length <= 1400000 &&
    /^data:image\/jpeg;base64,[A-Za-z0-9+/]+=*$/.test(image) &&
    Buffer.from(image.split(",")[1], "base64").length <= 1000000
  );
}

/** @param {unknown} value @param {readonly string[]} screenshots @returns {FeedbackAnnotation[]} */
function parseAnnotations(value, screenshots) {
  if (!Array.isArray(value) || value.length > 50) throw new Error("Invalid annotations");
  return value.map((/** @type {unknown} */ note) => {
    if (
      !isRecord(note) ||
      typeof note.screenshot !== "number" ||
      !Number.isInteger(note.screenshot) ||
      note.screenshot < 0 ||
      note.screenshot >= screenshots.length ||
      typeof note.comment !== "string" ||
      note.comment.length > 1000
    )
      throw new Error("Invalid annotation");
    const region = note.region;
    /** @type {FeedbackRegion | undefined} */
    let parsed;
    if (region !== undefined) {
      if (!isRecord(region) || !isOneOf(FEEDBACK_REGION_KINDS, region.kind))
        throw new Error("Invalid region");
      const { x, y } = region;
      if (region.kind === FEEDBACK_REGION_KIND.area) {
        const { width, height } = region;
        if (
          !isUnitFraction(x) ||
          !isUnitFraction(y) ||
          !isUnitFraction(width) ||
          !isUnitFraction(height)
        )
          throw new Error("Invalid coordinates");
        if (width <= 0 || height <= 0 || x + width > 1.000001 || y + height > 1.000001)
          throw new Error("Invalid bounds");
        parsed = { kind: "area", x, y, width, height };
      } else {
        if (!isUnitFraction(x) || !isUnitFraction(y)) throw new Error("Invalid coordinates");
        parsed = { kind: "point", x, y };
      }
    }
    return {
      screenshot: note.screenshot,
      comment: note.comment.trim(),
      ...(parsed ? { region: parsed } : {})
    };
  });
}

/** @param {unknown} value @param {{ home: string }} options @returns {FeedbackReport} */
function normalizeReport(value, options) {
  if (
    !isRecord(value) ||
    typeof value.id !== "string" ||
    !UUID.test(value.id) ||
    typeof value.comment !== "string" ||
    value.comment.length > 4000 ||
    typeof value.email !== "string" ||
    value.email.length > 254 ||
    (value.email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.email.trim())) ||
    !isOneOf(FEEDBACK_CATEGORIES, value.category)
  )
    throw new Error("Invalid feedback");
  const screenshots = value.screenshots;
  if (!Array.isArray(screenshots) || screenshots.length > 3 || !screenshots.every(isScreenshot))
    throw new Error("Invalid screenshots");
  const annotations = parseAnnotations(value.annotations ?? [], screenshots);
  const problem =
    value.problem === undefined || value.problem === null
      ? undefined
      : normalizeProblem(value.problem, options);
  if (value.withDiagnostics !== undefined && typeof value.withDiagnostics !== "boolean")
    throw new Error("Invalid feedback");
  if (!value.comment.trim() && !annotations.some((note) => note.comment) && problem === undefined)
    throw new Error("Missing comment");
  return {
    id: value.id,
    comment: value.comment.trim(),
    email: value.email.trim(),
    category: value.category,
    screenshots,
    annotations,
    withDiagnostics: value.withDiagnostics ?? true,
    ...(problem === undefined ? {} : { problem })
  };
}

/**
 * @param {{
 *   directory: string,
 *   home: string,
 *   fetch?: FetchLike,
 *   diagnostics: () => unknown,
 * }} options
 */
function createFeedback({ directory, home, fetch: send = fetch, diagnostics }) {
  const file = path.join(directory, "feedback-outbox.json");
  /** @type {Promise<unknown>} */
  let serial = Promise.resolve();
  /** @type {Map<string, Promise<ReturnType<typeof summary>>>} */
  const active = new Map();
  /** @returns {Promise<FeedbackEntry[]>} */
  async function read() {
    try {
      const entries = parseJsonText(await fs.readFile(file, "utf8"));
      if (!Array.isArray(entries)) throw new TypeError("The feedback outbox is not a list");
      return /** @type {FeedbackEntry[]} */ (entries);
    } catch (error) {
      if (isMissingFile(error)) return [];
      throw error;
    }
  }
  /**
   * @template T
   * @param {(entries: FeedbackEntry[]) => T} change
   * @returns {Promise<T>}
   */
  function update(change) {
    const next = serial.then(async () => {
      const entries = await read();
      const result = change(entries);
      await fs.mkdir(directory, { recursive: true });
      await writeAtomic(file, JSON.stringify(entries));
      return result;
    });
    serial = next.catch(() => {});
    return next;
  }
  /** @param {FeedbackEntry} entry */
  function summary(entry) {
    return {
      id: entry.id,
      comment: entry.comment,
      createdAt: entry.createdAt,
      status: entry.status
    };
  }
  /** @param {unknown} value @returns {Promise<ReturnType<typeof summary>>} */
  async function submit(value) {
    const report = normalizeReport(value, { home });
    const running = active.get(report.id);
    if (running) return running;
    const work = (async () => {
      const entry = await update((entries) => {
        const existing = entries.find((item) => item.id === report.id);
        if (existing) {
          if (
            isPending(existing) &&
            JSON.stringify(normalizeReport(existing.payload, { home })) !== JSON.stringify(report)
          ) {
            throw new Error("Retry the saved report before editing it");
          }
          return existing;
        }
        if (entries.filter(isPending).length >= 20)
          throw new Error("Retry or remove a pending report first");
        /** @type {FeedbackEntry} */
        const added = {
          id: report.id,
          comment:
            report.comment ||
            report.annotations
              .map((note) => note.comment)
              .filter(Boolean)
              .join("\n\n"),
          createdAt: new Date().toISOString(),
          status: "pending",
          payload: { ...report, diagnostics: report.withDiagnostics ? diagnostics() : null }
        };
        entries.push(added);
        while (entries.length > 50) {
          const index = entries.findIndex(isSent);
          if (index < 0) break;
          entries.splice(index, 1);
        }
        return added;
      });
      if (isSent(entry)) return summary(entry);
      try {
        const body = JSON.stringify(entry.payload);
        const response = await send(ENDPOINT, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body,
          signal: AbortSignal.timeout(20000),
          redirect: "error"
        });
        if (!response.ok) return summary(entry);
        const receipt = await readJsonBody(response);
        if (
          fieldOf(receipt, "id") !== report.id ||
          fieldOf(receipt, "status") !== RECEIPT_STATUS.received
        )
          return summary(entry);
        return await update((entries) => {
          const saved = entries.find((item) => item.id === report.id);
          if (!saved) throw new Error("Report not found");
          saved.status = "sent";
          delete saved.payload;
          return summary(saved);
        });
      } catch {
        return summary(entry);
      }
    })();
    active.set(report.id, work);
    try {
      return await work;
    } finally {
      active.delete(report.id);
    }
  }
  return {
    submit,
    retryPending: async () => {
      await serial;
      const entries = await read();
      for (const entry of entries) {
        if (!isPending(entry)) continue;
        await submit(entry.payload).catch(() => {});
      }
    },
    list: async () => {
      await serial;
      return (await read()).map(summary).reverse();
    },
    pendingCount: async () => {
      await serial;
      return (await read()).filter(isPending).length;
    },
    /** @param {unknown} id */
    retry: async (id) => {
      await serial;
      const entry = (await read()).find((item) => item.id === id);
      if (!entry) throw new Error("Report not found");
      return isSent(entry) ? summary(entry) : submit(entry.payload);
    },
    /** @param {unknown} id */
    remove: (id) =>
      update((entries) => {
        if (typeof id === "string" && active.has(id))
          throw new Error("Wait for this send to finish");
        const index = entries.findIndex((item) => item.id === id);
        if (index >= 0) entries.splice(index, 1);
      })
  };
}

const OFFLINE_POLL_MS = 15_000;
const RETRY_BASE_MS = 30_000;
const RETRY_MAX_MS = 30 * 60_000;

/** @param {{ online: boolean, failures: number }} options */
function outboxRetryDelay({ online, failures }) {
  if (!online) return OFFLINE_POLL_MS;
  if (failures === 0) return 0;
  return backoffDelayMs({ initialMs: RETRY_BASE_MS, maxMs: RETRY_MAX_MS }, failures);
}

/**
 * @param {{
 *   outbox: { pendingCount: () => Promise<number>, retryPending: () => Promise<void> },
 *   isOnline: () => boolean,
 * }} options
 */
function createOutboxRetry({ outbox, isOnline }) {
  /** @type {NodeJS.Timeout | undefined} */
  let timer;
  let failures = 0;
  let running = false;
  let again = false;
  async function tick() {
    timer = undefined;
    if (running) {
      again = true;
      return;
    }
    running = true;
    try {
      if ((await outbox.pendingCount()) === 0) {
        failures = 0;
        return;
      }
      const online = isOnline();
      if (online) {
        await outbox.retryPending();
        if ((await outbox.pendingCount()) === 0) {
          failures = 0;
          return;
        }
        failures += 1;
      }
      timer = setTimeout(() => void tick(), outboxRetryDelay({ online, failures })).unref();
    } catch {
      timer = setTimeout(() => void tick(), OFFLINE_POLL_MS).unref();
    } finally {
      running = false;
      if (again) {
        again = false;
        kick();
      }
    }
  }
  function kick() {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    void tick();
  }
  return {
    kick,
    dispose: () => {
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;
    }
  };
}

/**
 * @param {{
 *   ipcMain: import("electron").IpcMain,
 *   app: Pick<import("electron").App, "getPath">,
 *   isTrustedSender: (event: import("electron").IpcMainInvokeEvent | import("electron").IpcMainEvent) => boolean,
 *   fetch: FetchLike,
 *   isOnline: () => boolean,
 *   serviceLogPath: () => string,
 *   desktopLogPath: () => string,
 *   buildLabel: string,
 *   capturePane?: () => Promise<{ image: import("electron").NativeImage, bounds: { x: number, y: number, width: number, height: number } } | null>,
 * }} options
 */
function registerFeedback({
  ipcMain,
  app,
  isTrustedSender,
  fetch,
  isOnline,
  serviceLogPath,
  desktopLogPath,
  buildLabel,
  capturePane = async () => null
}) {
  const home = app.getPath("home");
  const feedback = createFeedback({
    directory: app.getPath("userData"),
    home,
    fetch,
    diagnostics: () => ({
      appVersion: buildLabel,
      electron: process.versions.electron,
      platform: "darwin",
      architecture: process.arch,
      osVersion: systemName()
    })
  });
  const outboxRetry = createOutboxRetry({ outbox: feedback, isOnline });
  defineHandlers(
    ipcMain,
    ipcContract.feedback,
    {
      list: () => feedback.list(),
      submit: async (_event, value) => {
        const receipt = await feedback.submit(value);
        if (isPending(receipt)) outboxRetry.kick();
        return receipt;
      },
      problemLog: async () => {
        const [service, desktop] = await Promise.all([
          readProblemLog({ filePath: serviceLogPath(), home }),
          readProblemLog({ filePath: desktopLogPath(), home }).catch(() => [])
        ]);
        return mergeProblemLogs(service, desktop);
      },
      retry: (_event, id) => feedback.retry(id),
      remove: (_event, id) => feedback.remove(id),
      capture: async (event, rect) => {
        if (
          !rect ||
          ![rect.x, rect.y, rect.width, rect.height].every(Number.isFinite) ||
          rect.width < 1 ||
          rect.height < 1 ||
          rect.width > 10000 ||
          rect.height > 10000 ||
          rect.x < 0 ||
          rect.y < 0
        )
          throw new Error("Select a visible area first");
        const zoom = event.sender.getZoomFactor();
        const area = {
          x: Math.round(rect.x * zoom),
          y: Math.round(rect.y * zoom),
          width: Math.round(rect.width * zoom),
          height: Math.round(rect.height * zoom)
        };
        const captured = await event.sender.capturePage(area);
        if (captured.isEmpty()) throw new Error("Could not capture this area");
        const pane = await capturePane().catch(() => null);
        const image = pane
          ? withPane(captured, area, pane, require("electron").nativeImage)
          : captured;
        return image.toDataURL({ scaleFactor: Math.max(...image.getScaleFactors()) });
      }
    },
    mainFrameTrust(isTrustedSender)
  );
  outboxRetry.kick();
  return outboxRetry;
}
/** @typedef {{ x: number, y: number, width: number, height: number }} Box */

/**
 * @param {{ bitmap: Buffer, width: number, height: number }} base
 * @param {{ bitmap: Buffer, width: number, height: number }} layer
 * @param {number} left @param {number} top
 */
function blit(base, layer, left, top) {
  const startX = Math.max(0, -left);
  const endX = Math.min(layer.width, base.width - left);
  if (endX <= startX) return;
  for (let row = Math.max(0, -top); row < layer.height; row++) {
    const y = top + row;
    if (y >= base.height) break;
    const from = (row * layer.width + startX) * 4;
    const to = (y * base.width + left + startX) * 4;
    layer.bitmap.copy(base.bitmap, to, from, from + (endX - startX) * 4);
  }
}

/**
 * @param {import("electron").NativeImage} windowImage the capture of `area`
 * @param {Box} area
 * @param {{ image: import("electron").NativeImage, bounds: Box }} pane
 * @param {typeof import("electron").nativeImage} nativeImage
 */
function withPane(windowImage, area, pane, nativeImage) {
  const factor = Math.max(...windowImage.getScaleFactors());
  const size = windowImage.getSize(factor);
  const target = {
    width: Math.round(pane.bounds.width * factor),
    height: Math.round(pane.bounds.height * factor)
  };
  if (target.width < 1 || target.height < 1) return windowImage;
  const left = Math.round((pane.bounds.x - area.x) * factor);
  const top = Math.round((pane.bounds.y - area.y) * factor);
  if (left >= size.width || top >= size.height) return windowImage;
  const layer = pane.image.resize(target);
  const layerSize = layer.getSize();
  const base = {
    bitmap: windowImage.toBitmap({ scaleFactor: factor }),
    width: size.width,
    height: size.height
  };
  blit(base, { bitmap: layer.toBitmap(), ...layerSize }, left, top);
  return nativeImage.createFromBitmap(base.bitmap, {
    width: size.width,
    height: size.height,
    scaleFactor: factor
  });
}

module.exports = { registerFeedback };
