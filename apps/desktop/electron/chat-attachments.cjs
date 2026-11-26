const { randomUUID } = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");
const { isWithin } = require("./vendor/std.cjs");
const { isAccessDenied, isMissingFile } = require("./errno-values.cjs");

const MAX_COPY_BYTES = 1024 * 1024 * 1024;
const ATTACHMENT_ENTRY = Object.freeze({ file: "file", directory: "directory" });
const ATTACHMENT_PLAN = Object.freeze({ copy: "copy", reference: "reference" });

/**
 * @param {{ home: string, downloads: string, temp: ReadonlyArray<string> }} places
 * @returns {ReadonlyArray<string>}
 */
function temporaryRoots({ home, downloads, temp }) {
  return [
    downloads,
    path.join(home, ".Trash"),
    ...temp,
    "/tmp",
    "/private/tmp",
    "/var/folders",
    "/private/var/folders"
  ];
}

/**
 * @param {{ path: string, kind: "file" | "directory", size: number }} file
 * @param {{ temporary: ReadonlyArray<string>, uploads: string }} roots
 * @returns {"copy" | "reference"}
 */
function attachmentPlan(file, roots) {
  if (file.kind !== ATTACHMENT_ENTRY.file || file.size > MAX_COPY_BYTES) return "reference";
  if (isWithin(roots.uploads, file.path)) return "reference";
  return roots.temporary.some((root) => isWithin(root, file.path)) ? "copy" : "reference";
}

/**
 * @typedef {{ kind: "attached", path: string, name: string, entry: "file" | "directory" }
 *   | { kind: "error", name: string, reason: "missing" | "permission" | "unsupported" | "failed" }} AttachResult
 */

/**
 * @param {string} name
 * @param {string} uploads
 * @param {(target: string) => Promise<void>} write
 * @returns {Promise<AttachResult>}
 */
async function saveAttachment(name, uploads, write) {
  const directory = path.join(uploads, randomUUID());
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  const target = path.join(directory, name);
  try {
    await write(target);
    return { kind: "attached", path: target, name, entry: "file" };
  } catch (error) {
    await fs.rm(directory, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
}

/**
 * @param {unknown} sourcePath
 * @param {{ temporary: ReadonlyArray<string>, uploads: string }} roots
 * @returns {Promise<AttachResult>}
 */
async function attachLocalFile(sourcePath, roots) {
  const pastedText =
    sourcePath &&
    typeof sourcePath === "object" &&
    "text" in sourcePath &&
    typeof sourcePath.text === "string"
      ? sourcePath.text
      : undefined;
  const localPath =
    typeof sourcePath === "string" && path.isAbsolute(sourcePath) ? sourcePath : undefined;
  const name = localPath === undefined ? "Pasted text.txt" : path.basename(localPath);
  try {
    if (pastedText !== undefined) {
      return await saveAttachment(name, roots.uploads, (target) =>
        fs.writeFile(target, pastedText, { mode: 0o600 })
      );
    }
    if (localPath === undefined) return { kind: "error", name: "", reason: "unsupported" };
    const resolved = await fs.realpath(localPath);
    const info = await fs.stat(resolved);
    if (!info.isFile() && !info.isDirectory())
      return { kind: "error", name, reason: "unsupported" };
    const kind = info.isFile() ? "file" : "directory";
    const plan = attachmentPlan({ path: resolved, kind, size: info.size }, roots);
    if (plan === ATTACHMENT_PLAN.reference)
      return { kind: "attached", path: localPath, name, entry: kind };
    return await saveAttachment(name, roots.uploads, (target) => fs.copyFile(resolved, target));
  } catch (error) {
    if (isMissingFile(error) && localPath !== undefined)
      return { kind: "error", name, reason: "missing" };
    if (isAccessDenied(error)) return { kind: "error", name, reason: "permission" };
    return { kind: "error", name, reason: "failed" };
  }
}

module.exports = { attachLocalFile, temporaryRoots };
