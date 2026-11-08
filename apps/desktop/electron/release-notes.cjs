const { readdirSync, readFileSync } = require("node:fs");
const path = require("node:path");
const { errorText } = require("./unknown.cjs");
const { releaseChannel } = require("./release-channel.cjs");

const SECTIONS = /** @type {const} */ (["New", "Fixed"]);
const MIN_BULLETS = 3;
const MAX_BULLETS = 6;
const MAX_BULLET = 160;
const COMMIT_HASH = /\b(?=[0-9a-f]*\d)[0-9a-f]{7,40}\b/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * @typedef {{
 *   version: string,
 *   date: string,
 *   draft: boolean,
 *   new: ReadonlyArray<string>,
 *   fixed: ReadonlyArray<string>
 * }} ReleaseNotes
 */

/**
 * @param {ReadonlyArray<string>} lines
 */
function collectSections(lines) {
  /** @type {Record<(typeof SECTIONS)[number], string[]>} */
  const bullets = { New: [], Fixed: [] };
  /** @type {(typeof SECTIONS)[number] | undefined} */
  let section;
  let lastIndex = -1;
  /** @type {Array<(typeof SECTIONS)[number]>} */
  const seen = [];
  for (const line of lines) {
    if (line.trim() === "") continue;
    const heading = /^## (.+?)\s*$/.exec(line);
    if (heading !== null) {
      const index = SECTIONS.indexOf(/** @type {never} */ (heading[1]));
      if (index === -1) throw new Error(`Unknown section "${heading[1]}" (## New, ## Fixed)`);
      if (index <= lastIndex) throw new Error("## New comes before ## Fixed, each once");
      section = SECTIONS[index];
      lastIndex = index;
      seen.push(section);
      continue;
    }
    const bullet = /^- (.+?)\s*$/.exec(line);
    if (bullet === null) throw new Error(`Expected "- " bullet or "## " section, got: ${line}`);
    if (section === undefined) throw new Error("A bullet comes before any ## section");
    const item = bullet[1];
    if (item.length > MAX_BULLET)
      throw new Error(`Bullet longer than ${MAX_BULLET} characters: ${item}`);
    if (COMMIT_HASH.test(item)) throw new Error(`Bullet names a commit hash: ${item}`);
    bullets[section].push(item);
  }
  return { bullets, seen };
}

/**
 * @param {string} text
 * @returns {ReleaseNotes}
 */
function parseReleaseNotes(text) {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  if (lines[0] !== "---") throw new Error("Release notes start with a --- frontmatter block");
  const end = lines.indexOf("---", 1);
  if (end === -1) throw new Error("Release notes frontmatter has no closing ---");
  /** @type {Map<string, string>} */
  const fields = new Map();
  for (const line of lines.slice(1, end)) {
    const match = /^(\w+):\s*(.*?)\s*$/.exec(line);
    if (match === null) throw new Error(`Frontmatter line is not "key: value": ${line}`);
    fields.set(match[1], match[2]);
  }
  for (const key of fields.keys())
    if (!["version", "date", "draft"].includes(key))
      throw new Error(`Unknown frontmatter field "${key}" (version, date, draft)`);
  const version = fields.get("version") ?? "";
  if (version === "") throw new Error("Frontmatter needs version: X.Y.Z");
  const date = fields.get("date") ?? "";
  if (!DATE.test(date)) throw new Error("Frontmatter needs date: YYYY-MM-DD");
  const draftField = fields.get("draft");
  if (draftField !== undefined && draftField !== "true" && draftField !== "false")
    throw new Error("draft is true or false");

  const { bullets, seen } = collectSections(lines.slice(end + 1));
  const count = bullets.New.length + bullets.Fixed.length;
  if (count < MIN_BULLETS || count > MAX_BULLETS)
    throw new Error(`Release notes hold ${MIN_BULLETS}–${MAX_BULLETS} bullets (found ${count})`);
  for (const name of seen)
    if (bullets[name].length === 0) throw new Error(`## ${name} has no bullets; remove it`);
  return { version, date, draft: draftField === "true", new: bullets.New, fixed: bullets.Fixed };
}

/**
 * @param {{ version: string, text: string | undefined, tracked: boolean }} input
 *   text: the file's contents (undefined when missing); tracked: committed and unchanged
 * @returns {string | undefined}
 */
function releaseNotesProblem({ version, text, tracked }) {
  const file = releaseNotesFile(version);
  if (text === undefined)
    return `${file} is missing. Write it from git log <last tag>..main and the release plan's "Next release" section (docs/releasing.md).`;
  /** @type {ReleaseNotes} */
  let notes;
  try {
    notes = parseReleaseNotes(text);
  } catch (error) {
    return `${file}: ${errorText(error)}`;
  }
  if (notes.version !== version) return `${file} says version ${notes.version}, not ${version}.`;
  if (notes.draft) return `${file} is still a draft; review it and remove "draft: true".`;
  if (!tracked) return `${file} has uncommitted changes; commit it first.`;
  return undefined;
}

/**
 * @param {ReleaseNotes} notes
 */
function releaseNotesBody(notes) {
  return [
    ["New", notes.new],
    ["Fixed", notes.fixed]
  ]
    .filter(([, items]) => items.length > 0)
    .map(([name, items]) => `## ${name}\n${[...items].map((item) => `- ${item}`).join("\n")}`)
    .join("\n\n");
}

/**
 * @typedef {Readonly<{
 *   new: ReadonlyArray<string>,
 *   fixed: ReadonlyArray<string>,
 *   date: string | undefined,
 * }>} UpdateNotes
 */

/**
 * @param {string} body
 * @returns {{ new: ReadonlyArray<string>, fixed: ReadonlyArray<string> } | undefined}
 *   undefined when the body is not in the notes format or holds no bullet
 */
function parseReleaseNotesBody(body) {
  try {
    const { bullets } = collectSections(body.replace(/\r\n/g, "\n").split("\n"));
    if (bullets.New.length + bullets.Fixed.length === 0) return undefined;
    return { new: bullets.New, fixed: bullets.Fixed };
  } catch {
    return undefined;
  }
}

/**
 * The notes of an update from electron-updater's update info. `releaseNotes`
 * is the feed's string; it may also be a list of per-version notes or null,
 * which this does not read.
 * @param {{ releaseNotes?: unknown, releaseDate?: unknown }} info
 * @returns {UpdateNotes | undefined}
 */
function updateNotesFrom(info) {
  if (typeof info.releaseNotes !== "string") return undefined;
  const sections = parseReleaseNotesBody(info.releaseNotes);
  if (sections === undefined) return undefined;
  const day = typeof info.releaseDate === "string" ? info.releaseDate.slice(0, 10) : "";
  return { ...sections, date: DATE.test(day) ? day : undefined };
}

/**
 * @param {string} version a release version
 * @returns {ReadonlyArray<number>}
 */
function versionParts(version) {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-beta\.(\d+))?$/.exec(version);
  if (match === null) return [];
  const [, major, minor, patch, beta] = match;
  return [
    Number(major),
    Number(minor),
    Number(patch),
    beta === undefined ? Number.POSITIVE_INFINITY : Number(beta)
  ];
}

/**
 * @param {string} a
 * @param {string} b
 */
function compareReleaseVersions(a, b) {
  const right = versionParts(b);
  for (const [index, part] of versionParts(a).entries()) {
    const other = right[index] ?? 0;
    if (part !== other) return part < other ? -1 : 1;
  }
  return 0;
}

/**
 * @param {{ files: ReadonlyArray<{ name: string, text: string }>, upTo: string }} input
 * @returns {Array<{ notes: ReleaseNotes, text: string }>}
 */
function finishedReleaseNotes({ files, upTo }) {
  /** @type {Array<{ notes: ReleaseNotes, text: string }>} */
  const found = [];
  for (const { name, text } of files) {
    try {
      const notes = parseReleaseNotes(text);
      if (notes.draft || releaseChannel(notes.version) === undefined) continue;
      if (name !== `${notes.version}.md`) continue;
      if (compareReleaseVersions(notes.version, upTo) > 0) continue;
      found.push({ notes, text });
    } catch {}
  }
  return found.sort((a, b) => compareReleaseVersions(b.notes.version, a.notes.version));
}

/**
 * @param {{ dir: string, upTo: string }} input
 * @returns {ReleaseNotes[]}
 */
function readReleaseHistory({ dir, upTo }) {
  /** @type {Array<{ name: string, text: string }>} */
  const files = [];
  try {
    for (const name of readdirSync(dir)) {
      if (!name.endsWith(".md")) continue;
      try {
        files.push({ name, text: readFileSync(path.join(dir, name), "utf8") });
      } catch {}
    }
  } catch {
    return [];
  }
  return finishedReleaseNotes({ files, upTo }).map(({ notes }) => notes);
}

/** @param {string} version repository-relative path of a version's notes */
function releaseNotesFile(version) {
  return `docs/releases/${version}.md`;
}

module.exports = {
  finishedReleaseNotes,
  parseReleaseNotes,
  readReleaseHistory,
  releaseNotesProblem,
  releaseNotesBody,
  releaseNotesFile,
  updateNotesFrom
};
