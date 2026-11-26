import path from "node:path";
import { parse } from "yaml";
import { parseJson } from "../../../../tooling/json-edge.mjs";
import { RELEASE_CHANNEL } from "../../../../tooling/node-values.mjs";
import { createRequire } from "node:module";

const { releaseChannel, releaseFeedUrl } = createRequire(import.meta.url)(
  "../../electron/release-channel.cjs"
);
const UPDATE_INFO_FILE = "update-info.json";
const SUPERVISOR_SOURCE = "supervisor";
const READY_EVENT = "ready";
export const DOWNLOAD_STATE = Object.freeze({
  none: "none",
  downloading: "downloading",
  complete: "complete",
  wrongSize: "wrong-size"
});
export const VERSION_PARTS = /^(\d+)\.(\d+)\.(\d+)(?:-beta\.(\d+))?$/;

export function compareVersions(left, right) {
  const parts = (version) => {
    const match = releaseChannel(version) === undefined ? null : VERSION_PARTS.exec(version);
    if (match === null) throw new Error(`Not an Arden release version: ${JSON.stringify(version)}`);
    const beta = match[4] === undefined ? Number.POSITIVE_INFINITY : Number(match[4]);
    return [Number(match[1]), Number(match[2]), Number(match[3]), beta];
  };
  const a = parts(left);
  const b = parts(right);
  for (let index = 0; index < a.length; index += 1) {
    if (a[index] !== b[index]) return a[index] < b[index] ? -1 : 1;
  }
  return 0;
}

/** @param {string} text */

export function feedRelease(text) {
  const document = parse(text);
  const version = document?.version;
  if (typeof version !== "string" || releaseChannel(version) === undefined) {
    throw new Error(`The channel file has no release version (got ${JSON.stringify(version)})`);
  }
  const files = Array.isArray(document.files) ? document.files : [];
  const zip = files.find(
    (file) =>
      typeof file?.url === "string" && file.url.endsWith(".zip") && file.url.includes("arm64")
  );
  if (zip === undefined || !Number.isSafeInteger(zip.size) || typeof zip.sha512 !== "string") {
    throw new Error(`The channel file for ${version} lists no arm64 zip with a size and sha512`);
  }
  return { version, zip: { name: path.basename(zip.url), size: zip.size, sha512: zip.sha512 } };
}

/**
 * @param {{ from: string, feedText: string, updateFeed?: string }} input
 */

export function smokePlan({ from, feedText, updateFeed }) {
  const channel = releaseChannel(from);
  if (channel === undefined) {
    throw new Error(`smoke-v${from}: FROM must be X.Y.Z or X.Y.Z-beta.N`);
  }
  const { version: to, zip } = feedRelease(feedText);
  const order = compareVersions(to, from);
  if (order === 0) {
    throw new Error(
      `The ${channel} feed still offers ${from}, the version this smoke starts from: publish a newer version first`
    );
  }
  if (order < 0) {
    throw new Error(`The ${channel} feed offers ${to}, older than ${from}: nothing to update to`);
  }
  return { from, to, channel, feedUrl: releaseFeedUrl(channel), updateFeed, zip };
}

/**
 * @param {{ to: string, live: { latest: string | undefined, beta: string | undefined } }} input
 */

export function stagedFrom({ to, live }) {
  if (releaseChannel(to) === RELEASE_CHANNEL.beta) return live.beta;
  if (live.latest !== undefined) return live.latest;
  return live.beta !== undefined && compareVersions(live.beta, to) < 0 ? live.beta : undefined;
}

/** @param {{ home: string, appUpdateYml: string }} input */

export function updaterPendingDir({ home, appUpdateYml }) {
  const name = parse(appUpdateYml)?.updaterCacheDirName;
  if (typeof name !== "string" || name === "" || name.includes("/") || name.startsWith(".")) {
    throw new Error(
      `app-update.yml has no usable updaterCacheDirName (got ${JSON.stringify(name)})`
    );
  }
  return path.join(home, "Library", "Caches", name, "pending");
}

/**
 * @param {{ entries: ReadonlyArray<{ name: string, size: number }>, zip: { name: string, size: number } }} input
 * @returns {{ state: "none" | "downloading" | "complete" | "wrong-size", bytes: number }}
 */

export function pendingDownload({ entries, zip }) {
  const done = entries.find((entry) => entry.name === zip.name);
  const info = entries.some((entry) => entry.name === UPDATE_INFO_FILE);
  if (done !== undefined && info) {
    return {
      state: done.size === zip.size ? DOWNLOAD_STATE.complete : DOWNLOAD_STATE.wrongSize,
      bytes: done.size
    };
  }
  const partial = entries.find((entry) => entry.name === `temp-${zip.name}`) ?? done;
  return partial === undefined
    ? { state: DOWNLOAD_STATE.none, bytes: 0 }
    : { state: DOWNLOAD_STATE.downloading, bytes: partial.size };
}

/**
 * @param {{ logText: string, version: string, since: string }} input
 */

export function daemonReady({ logText, version, since }) {
  const after = Date.parse(since);
  return logText.split("\n").some((line) => {
    if (!line.trim().startsWith("{")) return false;
    try {
      const record = parseJson(line);
      return (
        record.source === SUPERVISOR_SOURCE &&
        record.event === READY_EVENT &&
        record.appVersion === version &&
        Date.parse(record.timestamp) >= after
      );
    } catch {
      return false;
    }
  });
}

/** @param {{ plan: { from: string, to: string } | null, stages: ReadonlyArray<{ name: string, ok: boolean, detail: string }> }} input */

export function renderSummary({ plan, stages }) {
  const lines = [
    `## Update smoke: ${plan === null ? "no plan" : `${plan.from} → ${plan.to}`}`,
    "",
    "| Stage | Result | Detail |",
    "| --- | --- | --- |"
  ];
  for (const stage of stages) {
    const detail = stage.detail.replaceAll("|", "\\|").replaceAll("\n", " ");
    lines.push(`| ${stage.name} | ${stage.ok ? "pass" : "FAIL"} | ${detail} |`);
  }
  if (stages.length === 0) lines.push("| (none) | FAIL | no stage ran |");
  return `${lines.join("\n")}\n`;
}
