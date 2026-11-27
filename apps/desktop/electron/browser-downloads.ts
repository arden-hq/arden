import fs from "node:fs";
import path from "node:path";
import type { DownloadItem, Event } from "electron";
import type { BrowserTab } from "./browser-tab.cjs";
import { TAB_OWNER } from "./browser-tab-values.cjs";
import { BrowserToolHostError, hostError } from "./browser-tool-errors.cjs";
import { CONTENT_TYPE, URL_PROTOCOL } from "./http-values.cjs";
import { formatBytes } from "./vendor/std.cjs";

const DOWNLOAD_LIMITS = Object.freeze({
  maxBytes: 2 * 1024 * 1024 * 1024,
  maxActive: 3,
  windowBytes: 4 * 1024 * 1024 * 1024,
  windowMs: 10 * 60_000
});
const AGENT_DOWNLOAD_WINDOW_MS = 30_000;
const KEEP_RECORDS = 50;
const MAX_NAME_LENGTH = 200;

const DOWNLOAD_STATE = {
  progressing: "progressing",
  completed: "completed",
  cancelled: "cancelled",
  interrupted: "interrupted"
} as const;
type DownloadState = (typeof DOWNLOAD_STATE)[keyof typeof DOWNLOAD_STATE];

interface DownloadRecord {
  id: number;
  sessionId: string;
  tabRef: string;
  filename: string;
  path: string;
  source: string;
  mimeType: string;
  state: DownloadState;
  bytes: number;
  totalBytes: number;
  startedAt: number;
  delivered: boolean;
  reason: string | null;
}

export interface PublicDownload {
  readonly filename: string;
  readonly path: string;
  readonly source: string;
  readonly mime_type: string;
  readonly state: DownloadState;
  readonly bytes: number;
  readonly tab_ref: string;
  readonly reason?: string;
}

type DownloadItemLike = Pick<
  DownloadItem,
  | "getFilename"
  | "getURL"
  | "getMimeType"
  | "getReceivedBytes"
  | "getTotalBytes"
  | "setSavePath"
  | "cancel"
  | "on"
  | "once"
>;

export interface DownloadRegistry {
  readonly accept: (
    item: DownloadItemLike,
    owner: { sessionId: string; tabRef: string }
  ) => DownloadRecord;
  readonly waiting: (sessionId: string) => boolean;
  readonly startedSince: (sessionId: string, since: number) => PublicDownload | undefined;
  readonly wait: (
    sessionId: string,
    options: { signal?: AbortSignal | undefined; timeoutMs: number }
  ) => Promise<PublicDownload>;
}

function isProgressing(record: Pick<DownloadRecord, "state">): boolean {
  return record.state === DOWNLOAD_STATE.progressing;
}

function savesForAgent({
  ownership,
  sessionId,
  agentActive,
  lastAgentUseAt,
  waiting,
  now
}: {
  ownership: "agent" | "user";
  sessionId: string | null;
  agentActive: boolean;
  lastAgentUseAt: number | undefined;
  waiting: boolean;
  now: number;
}): boolean {
  if (ownership !== TAB_OWNER.agent || sessionId === null) return false;
  if (agentActive || waiting) return true;
  return lastAgentUseAt !== undefined && now - lastAgentUseAt <= AGENT_DOWNLOAD_WINDOW_MS;
}

function downloadFileName(suggested: unknown): string {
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

function uniqueDownloadPath(
  directory: string,
  name: string,
  taken: (candidate: string) => boolean
): string {
  const extension = path.extname(name);
  const stem = name.slice(0, name.length - extension.length) || name;
  for (let index = 0; ; index += 1) {
    const candidate = path.join(directory, index === 0 ? name : `${stem} (${index})${extension}`);
    if (!taken(candidate)) return candidate;
  }
}

function downloadSource(url: string): string {
  try {
    const parsed = new URL(url);
    if (parsed.protocol === URL_PROTOCOL.http || parsed.protocol === URL_PROTOCOL.https) {
      return `${parsed.origin}${parsed.pathname}`.slice(0, 2_048);
    }
    return `${parsed.protocol} URL`;
  } catch {
    return "unknown";
  }
}

function publicDownload(record: DownloadRecord): PublicDownload {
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

function downloadRefusal({
  active,
  windowUsed,
  expected
}: {
  active: number;
  windowUsed: number;
  expected: number;
}): string | null {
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

export function createDownloadRegistry({
  directory
}: {
  directory: () => string;
}): DownloadRegistry {
  const records: DownloadRecord[] = [];
  const reserved = new Set<string>();
  const spent: DownloadRecord[] = [];
  const listeners = new Set<() => void>();
  const waiters = new Map<string, number>();
  let nextId = 1;

  const changed = (): void => {
    for (const listener of [...listeners]) listener();
  };

  const keep = (record: DownloadRecord): void => {
    records.push(record);
    let excess = records.length - KEEP_RECORDS;
    for (let index = 0; excess > 0 && index < records.length;) {
      const current = records[index];
      if (current && isProgressing(current)) index += 1;
      else {
        records.splice(index, 1);
        excess -= 1;
      }
    }
  };

  const windowUsed = (sessionId: string): number => {
    const since = Date.now() - DOWNLOAD_LIMITS.windowMs;
    while (spent.length > 0) {
      const first = spent[0];
      if (!first || first.startedAt >= since || isProgressing(first)) break;
      spent.shift();
    }
    return spent
      .filter(
        (record) =>
          record.sessionId === sessionId && (record.startedAt >= since || isProgressing(record))
      )
      .reduce((total, record) => total + record.bytes, 0);
  };

  function accept(
    item: DownloadItemLike,
    { sessionId, tabRef }: { sessionId: string; tabRef: string }
  ): DownloadRecord {
    const name = downloadFileName(item.getFilename());
    const totalBytes = Math.max(0, item.getTotalBytes());
    const record: DownloadRecord = {
      id: nextId++,
      sessionId,
      tabRef,
      filename: name,
      path: "",
      source: downloadSource(item.getURL()),
      mimeType: item.getMimeType() || CONTENT_TYPE.octetStream,
      state: DOWNLOAD_STATE.progressing,
      bytes: 0,
      totalBytes,
      startedAt: Date.now(),
      delivered: false,
      reason: downloadRefusal({
        active: records.filter((other) => other.sessionId === sessionId && isProgressing(other))
          .length,
        windowUsed: windowUsed(sessionId),
        expected: totalBytes
      })
    };
    if (record.reason !== null) {
      record.state = DOWNLOAD_STATE.cancelled;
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
    const stop = (reason: string): void => {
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

  function waiting(sessionId: string): boolean {
    return (waiters.get(sessionId) ?? 0) > 0;
  }

  function startedSince(sessionId: string, since: number): PublicDownload | undefined {
    const record = records.find((item) => item.sessionId === sessionId && item.startedAt >= since);
    return record ? publicDownload(record) : undefined;
  }

  function wait(
    sessionId: string,
    { signal, timeoutMs }: { signal?: AbortSignal | undefined; timeoutMs: number }
  ): Promise<PublicDownload> {
    return new Promise((resolve, reject) => {
      const check = (): void => {
        const done = records.find(
          (record) => record.sessionId === sessionId && !record.delivered && !isProgressing(record)
        );
        if (!done) return;
        done.delivered = true;
        finish();
        resolve(publicDownload(done));
      };
      const onTimeout = (): void => {
        const pending = records.find(
          (record) => record.sessionId === sessionId && isProgressing(record)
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
      const onAbort = (): void => {
        finish();
        const error = new Error("Waiting for the download was cancelled");
        error.name = "AbortError";
        reject(error);
      };
      const timer = setTimeout(onTimeout, timeoutMs);
      const finish = (): void => {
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

export function downloadStartedNote(download: { filename: string; reason?: string }): string {
  if (download.reason !== undefined) {
    return `The page started a download of ${download.filename}, and Arden refused it: ${download.reason}`;
  }
  return `The page started a download of ${download.filename}. Call browser_wait with condition download to get the file when it finishes.`;
}

export async function waitForDownload(
  downloads: DownloadRegistry | null,
  sessionId: string,
  { tabRef, timeoutMs }: { tabRef: string; timeoutMs: number },
  signal: AbortSignal | undefined
): Promise<{
  result: string;
  preview: string;
  data: { tab_ref: string; download: PublicDownload };
}> {
  if (!downloads) {
    throw new BrowserToolHostError("browser_wait_failed", "Downloads are not available");
  }
  let download: PublicDownload;
  try {
    download = await downloads.wait(sessionId, { signal, timeoutMs });
  } catch (cause) {
    throw hostError(cause, "browser_wait_failed", "No download finished", { retryable: true });
  }
  if (download.state !== DOWNLOAD_STATE.completed) {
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

export function acceptBrowserDownload({
  tab,
  downloads,
  event,
  item,
  agentUseAt
}: {
  tab: BrowserTab | undefined;
  downloads: DownloadRegistry | null;
  event: Event;
  item: DownloadItem;
  agentUseAt: ReadonlyMap<string, number>;
}): void {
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

export function noteBrowserUse(
  agentUseAt: Map<string, number>,
  tabs: ReadonlyMap<string, BrowserTab>,
  sessionId: string | null,
  tabRef?: string
): void {
  const now = Date.now();
  if (sessionId) agentUseAt.set(sessionId, now);
  const tab = tabRef === undefined ? undefined : tabs.get(tabRef);
  if (tab && sessionId) {
    tab.lastAgentSessionId = sessionId;
    if (tab.sessionId !== null) agentUseAt.set(tab.sessionId, now);
  }
}
