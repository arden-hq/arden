const { formatBytes } = require("./vendor/std.cjs");
const fs = require("node:fs");
const path = require("node:path");
const { BrowserToolHostError, hostError } = require("./browser-tool-errors.cjs");

/**
 * Downloads the agent starts in its own browser tabs. Electron shows a Save
 * panel for any download that has no save path; an agent download gets one
 * here instead, in the user's Downloads folder, so the run does not stop at a
 * dialog the agent cannot see. The browser tool learns about each finished
 * download through `wait` (browser_wait condition=download).
 *
 * A download the person starts themselves keeps the Save panel: see
 * `savesForAgent`.
 */

const DOWNLOAD_LIMITS = Object.freeze({
  maxBytes: 2 * 1024 * 1024 * 1024,
  maxActive: 3,
  windowBytes: 4 * 1024 * 1024 * 1024,
  windowMs: 10 * 60_000
});
const AGENT_DOWNLOAD_WINDOW_MS = 30_000;
const KEEP_RECORDS = 50;
const MAX_NAME_LENGTH = 200;
const GIB = 1024 * 1024 * 1024;

/** @typedef {"progressing" | "completed" | "cancelled" | "interrupted"} DownloadState */
/**
 * @typedef {{
 *   id: number,
 *   sessionId: string,
 *   tabRef: string,
 *   filename: string,
 *   path: string,
 *   source: string,
 *   mimeType: string,
 *   state: DownloadState,
 *   bytes: number,
 *   totalBytes: number,
 *   startedAt: number,
 *   delivered: boolean,
 *   reason: string | null,
 * }} DownloadRecord
 */
/** @typedef {Pick<import("electron").DownloadItem, "getFilename" | "getURL" | "getMimeType" | "getReceivedBytes" | "getTotalBytes" | "setSavePath" | "cancel" | "on" | "once">} DownloadItemLike */

/**
 * @param {{ ownership: "agent" | "user", sessionId: string | null, agentActive: boolean, lastAgentUseAt: number | undefined, waiting: boolean, now: number }} input
 */
function savesForAgent({ ownership, sessionId, agentActive, lastAgentUseAt, waiting, now }) {
  if (ownership !== "agent" || sessionId === null) return false;
  if (agentActive || waiting) return true;
  return lastAgentUseAt !== undefined && now - lastAgentUseAt <= AGENT_DOWNLOAD_WINDOW_MS;
}

/**
 * @param {unknown} suggested
 */
function downloadFileName(suggested) {
  const base = path.basename(String(suggested ?? "").replaceAll("\\", "/"));
  const cleaned = base
    .replace(/[\u0000-\u001f\u007f:\u202a-\u202e\u2066-\u2069]/g, "")
    .replace(/^[.\s]+/, "")
    .trim();
  const name = cleaned || "download";
  if (name.length <= MAX_NAME_LENGTH) return name;
  const extension = path.extname(name).slice(0, 20);
  return `${name.slice(0, MAX_NAME_LENGTH - extension.length)}${extension}`;
}

/**
 * @param {string} directory @param {string} name @param {(candidate: string) => boolean} taken
 */
function uniqueDownloadPath(directory, name, taken) {
  const extension = path.extname(name);
  const stem = name.slice(0, name.length - extension.length) || name;
  for (let index = 0; ; index += 1) {
    const candidate = path.join(directory, index === 0 ? name : `${stem} (${index})${extension}`);
    if (!taken(candidate)) return candidate;
  }
}

/** @param {string} url */
function downloadSource(url) {
  try {
    const parsed = new URL(url);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return `${parsed.origin}${parsed.pathname}`.slice(0, 2_048);
    }
    return `${parsed.protocol} URL`;
  } catch {
    return "unknown";
  }
}

/** @param {DownloadRecord} record */
function publicDownload(record) {
  return {
    filename: record.filename,
    path: record.path,
    source: record.source,
    mime_type: record.mimeType,
    state: record.state,
    bytes: record.bytes,
    tab_ref: record.tabRef,
    ...(record.reason === null ? {} : { reason: record.reason })
  };
}

/**
 * @param {{ active: number, windowUsed: number, expected: number }} usage
 * @returns {string | null}
 */
function downloadRefusal({ active, windowUsed, expected }) {
  if (active >= DOWNLOAD_LIMITS.maxActive) {
    return `${DOWNLOAD_LIMITS.maxActive} downloads are already in progress in this chat. Wait for one to finish, then start this one again.`;
  }
  if (expected > DOWNLOAD_LIMITS.maxBytes) {
    return `The file is larger than the ${formatBytes(DOWNLOAD_LIMITS.maxBytes)} limit for one download.`;
  }
  if (windowUsed + expected > DOWNLOAD_LIMITS.windowBytes) {
    return `This chat downloaded ${formatBytes(windowUsed)} in the last ${DOWNLOAD_LIMITS.windowMs / 60_000} minutes; the limit is ${formatBytes(DOWNLOAD_LIMITS.windowBytes)}. Wait before downloading more.`;
  }
  return null;
}

/**
 * @param {{ directory: () => string }} options
 */
function createDownloadRegistry({ directory }) {
  /** @type {DownloadRecord[]} */
  const records = [];
  /** @type {Set<string>} */
  const reserved = new Set();
  /** @type {DownloadRecord[]} */
  const spent = [];
  /** @type {Set<() => void>} */
  const listeners = new Set();
  /** @type {Map<string, number>} */
  const waiters = new Map();
  let nextId = 1;

  const changed = () => {
    for (const listener of [...listeners]) listener();
  };

  /** @param {DownloadRecord} record */
  const keep = (record) => {
    records.push(record);
    let excess = records.length - KEEP_RECORDS;
    for (let index = 0; excess > 0 && index < records.length;) {
      if (records[index].state === "progressing") index += 1;
      else {
        records.splice(index, 1);
        excess -= 1;
      }
    }
  };

  /** @param {string} sessionId */
  const windowUsed = (sessionId) => {
    const since = Date.now() - DOWNLOAD_LIMITS.windowMs;
    while (spent.length > 0 && spent[0].startedAt < since && spent[0].state !== "progressing") {
      spent.shift();
    }
    return spent
      .filter(
        (record) =>
          record.sessionId === sessionId &&
          (record.startedAt >= since || record.state === "progressing")
      )
      .reduce((total, record) => total + record.bytes, 0);
  };

  /**
   * Electron shows no dialog once a save path is set inside will-download.
   * @param {DownloadItemLike} item @param {{ sessionId: string, tabRef: string }} owner
   */
  function accept(item, { sessionId, tabRef }) {
    const name = downloadFileName(item.getFilename());
    const totalBytes = Math.max(0, item.getTotalBytes());
    /** @type {DownloadRecord} */
    const record = {
      id: nextId++,
      sessionId,
      tabRef,
      filename: name,
      path: "",
      source: downloadSource(item.getURL()),
      mimeType: item.getMimeType() || "application/octet-stream",
      state: "progressing",
      bytes: 0,
      totalBytes,
      startedAt: Date.now(),
      delivered: false,
      reason: downloadRefusal({
        active: records.filter(
          (other) => other.sessionId === sessionId && other.state === "progressing"
        ).length,
        windowUsed: windowUsed(sessionId),
        expected: totalBytes
      })
    };
    if (record.reason !== null) {
      record.state = "cancelled";
      item.cancel();
      keep(record);
      changed();
      return record;
    }
    const folder = directory();
    fs.mkdirSync(folder, { recursive: true });
    const target = uniqueDownloadPath(
      folder,
      name,
      (candidate) => reserved.has(candidate) || fs.existsSync(candidate)
    );
    reserved.add(target);
    item.setSavePath(target);
    record.filename = path.basename(target);
    record.path = target;
    keep(record);
    spent.push(record);
    /** @param {string} reason */
    const stop = (reason) => {
      if (record.reason !== null) return;
      record.reason = reason;
      item.cancel();
    };
    item.on("updated", () => {
      record.bytes = item.getReceivedBytes();
      if (record.bytes > DOWNLOAD_LIMITS.maxBytes) {
        stop(
          `The file passed the ${formatBytes(DOWNLOAD_LIMITS.maxBytes)} limit for one download.`
        );
      } else if (windowUsed(sessionId) > DOWNLOAD_LIMITS.windowBytes) {
        stop(
          `This chat's downloads passed ${formatBytes(DOWNLOAD_LIMITS.windowBytes)} in ${DOWNLOAD_LIMITS.windowMs / 60_000} minutes.`
        );
      }
    });
    item.once("done", (_event, state) => {
      record.bytes = item.getReceivedBytes();
      record.state = state;
      reserved.delete(target);
      changed();
    });
    changed();
    return record;
  }

  /** @param {string} sessionId */
  function waiting(sessionId) {
    return (waiters.get(sessionId) ?? 0) > 0;
  }

  /** @param {string} sessionId @param {number} since */
  function startedSince(sessionId, since) {
    const record = records.find((item) => item.sessionId === sessionId && item.startedAt >= since);
    return record ? publicDownload(record) : undefined;
  }

  /**
   * @param {string} sessionId @param {{ signal?: AbortSignal, timeoutMs: number }} options
   * @returns {Promise<ReturnType<typeof publicDownload>>}
   */
  function wait(sessionId, { signal, timeoutMs }) {
    return new Promise((resolve, reject) => {
      const check = () => {
        const done = records.find(
          (record) =>
            record.sessionId === sessionId && !record.delivered && record.state !== "progressing"
        );
        if (!done) return;
        done.delivered = true;
        finish();
        resolve(publicDownload(done));
      };
      const onTimeout = () => {
        const pending = records.find(
          (record) => record.sessionId === sessionId && record.state === "progressing"
        );
        finish();
        reject(
          new Error(
            pending
              ? `${pending.filename} is still downloading (${pending.bytes} of ${pending.totalBytes || "unknown"} bytes); wait again`
              : `No download finished within ${timeoutMs} ms`
          )
        );
      };
      const onAbort = () => {
        finish();
        const error = new Error("Waiting for the download was cancelled");
        error.name = "AbortError";
        reject(error);
      };
      const timer = setTimeout(onTimeout, timeoutMs);
      const finish = () => {
        clearTimeout(timer);
        listeners.delete(check);
        signal?.removeEventListener("abort", onAbort);
        const count = (waiters.get(sessionId) ?? 1) - 1;
        if (count > 0) waiters.set(sessionId, count);
        else waiters.delete(sessionId);
      };
      waiters.set(sessionId, (waiters.get(sessionId) ?? 0) + 1);
      listeners.add(check);
      signal?.addEventListener("abort", onAbort, { once: true });
      if (signal?.aborted) onAbort();
      else check();
    });
  }

  return Object.freeze({ accept, waiting, startedSince, wait });
}

/** @param {{ filename: string, reason?: string }} download */
function downloadStartedNote(download) {
  if (download.reason !== undefined) {
    return `The page started a download of ${download.filename}, and Arden refused it: ${download.reason}`;
  }
  return `The page started a download of ${download.filename}. Call browser_wait with condition download to get the file when it finishes.`;
}

/**
 * @param {ReturnType<typeof createDownloadRegistry> | null} downloads
 * @param {string} sessionId
 * @param {{ tabRef: string, timeoutMs: number }} operation
 * @param {AbortSignal | undefined} signal
 */
async function waitForDownload(downloads, sessionId, { tabRef, timeoutMs }, signal) {
  if (!downloads) {
    throw new BrowserToolHostError("browser_wait_failed", "Downloads are not available");
  }
  /** @type {ReturnType<typeof publicDownload>} */
  let download;
  try {
    download = await downloads.wait(sessionId, { signal, timeoutMs });
  } catch (cause) {
    throw hostError(cause, "browser_wait_failed", "No download finished", { retryable: true });
  }
  if (download.state !== "completed") {
    throw new BrowserToolHostError(
      "browser_wait_failed",
      `The download of ${download.filename} was ${download.state}; nothing was saved.${download.reason === undefined ? "" : ` ${download.reason}`}`
    );
  }
  return {
    result: `Downloaded ${download.filename} (${download.bytes} bytes) to ${download.path}\nFrom: ${download.source}\nType: ${download.mime_type}`,
    preview: `Downloaded ${download.filename}`,
    data: { tab_ref: tabRef, download }
  };
}

/**
 * @param {{
 *   tab: import("./browser-manager.cjs").BrowserTab | undefined,
 *   downloads: ReturnType<typeof createDownloadRegistry> | null,
 *   event: import("electron").Event,
 *   item: import("electron").DownloadItem,
 *   agentUseAt: ReadonlyMap<string, number>
 * }} input
 */
function acceptBrowserDownload({ tab, downloads, event, item, agentUseAt }) {
  if (!tab || !downloads) return;
  const sessionId = tab.sessionId ?? tab.lastAgentSessionId;
  if (sessionId === null) return;
  const agentDownload = savesForAgent({
    ownership: tab.localRoot === null ? tab.ownership : "user",
    sessionId,
    agentActive: tab.agentActive,
    lastAgentUseAt: agentUseAt.get(sessionId),
    waiting: downloads.waiting(sessionId),
    now: Date.now()
  });
  if (!agentDownload) return;
  const record = downloads.accept(item, { sessionId, tabRef: tab.id });
  if (record.reason !== null) event.preventDefault();
}

/**
 * @param {Map<string, number>} agentUseAt
 * @param {ReadonlyMap<string, import("./browser-manager.cjs").BrowserTab>} tabs
 * @param {string | null} sessionId
 * @param {string} [tabRef]
 */
function noteBrowserUse(agentUseAt, tabs, sessionId, tabRef) {
  const now = Date.now();
  if (sessionId) agentUseAt.set(sessionId, now);
  const tab = tabRef === undefined ? undefined : tabs.get(tabRef);
  if (tab && sessionId) {
    tab.lastAgentSessionId = sessionId;
    if (tab.sessionId !== null) agentUseAt.set(tab.sessionId, now);
  }
}

module.exports = {
  noteBrowserUse,
  acceptBrowserDownload,
  createDownloadRegistry,
  downloadStartedNote,
  waitForDownload
};
