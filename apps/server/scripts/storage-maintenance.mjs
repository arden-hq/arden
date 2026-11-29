import { spawnSync } from "node:child_process"
import { existsSync, lstatSync, realpathSync, statSync } from "node:fs"
import { isAbsolute, resolve, join } from "node:path"
import { pathToFileURL } from "node:url"
import { DatabaseSync } from "node:sqlite"
import { databaseSchema } from "../dist/persistence/schema/database.js"
import { searchSchemaSection } from "../dist/persistence/schema/search.js"
import { errorMessage } from "@arden-hq/std/errors"

const usage = `Usage:
  storage-maintenance.mjs storage check --data-root <absolute-path> --confirm-stopped
  storage-maintenance.mjs search rebuild --data-root <absolute-path> --confirm-stopped

Both commands require lsof, stopped Arden and other SQLite clients, and checkpointed WAL files.`
const manifestSql =
  "SELECT type,name,tbl_name,sql FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*' ORDER BY type,name"

const immutableUri = (filename) => {
  const uri = pathToFileURL(filename)
  uri.searchParams.set("mode", "ro")
  uri.searchParams.set("immutable", "1")
  return uri.href
}
const openImmutable = (filename) => new DatabaseSync(immutableUri(filename), { readOnly: true })

const requireFile = (filename, optional = false) => {
  if (!existsSync(filename)) {
    if (optional) return false
    throw new Error(`Required storage file is absent: ${filename}`)
  }
  const entry = lstatSync(filename)
  if (!entry.isFile() || entry.isSymbolicLink()) throw new Error(`Unsafe storage file: ${filename}`)
  return true
}

const pathsFor = (dataRoot) => {
  if (!dataRoot || !isAbsolute(dataRoot) || dataRoot !== resolve(dataRoot)) {
    throw new Error("--data-root must be an explicit absolute canonical path")
  }
  if (
    !existsSync(dataRoot) ||
    !lstatSync(dataRoot).isDirectory() ||
    realpathSync(dataRoot) !== dataRoot
  ) {
    throw new Error("--data-root must be a real directory without symlinked ancestors")
  }
  const operational = join(dataRoot, "arden.db")
  const search = join(dataRoot, "search.sqlite")
  requireFile(operational)
  requireFile(search, true)
  for (const filename of [operational, search]) {
    for (const suffix of ["-wal", "-shm"]) requireFile(filename + suffix, true)
  }
  return { operational, search }
}

const assertNoWalBytes = (filenames) => {
  for (const filename of filenames) {
    const wal = `${filename}-wal`
    if (existsSync(wal) && statSync(wal).size > 0) {
      throw new Error(
        `Nonempty WAL requires stopped, checkpointed storage before this command: ${wal}`
      )
    }
  }
}

const currentSchema = () => {
  const memory = new DatabaseSync(":memory:")
  try {
    for (const statement of databaseSchema.statements) memory.exec(statement)
    return memory
      .prepare(manifestSql)
      .all()
      .map(({ type, name, tbl_name, sql }) => [type, name, tbl_name, sql])
  } finally {
    memory.close()
  }
}

const checkOperational = (database) => {
  if (database.prepare("PRAGMA integrity_check").get()?.integrity_check !== "ok") {
    throw new Error("Operational SQLite integrity check failed")
  }
  if (database.prepare("PRAGMA foreign_key_check").get() !== undefined) {
    throw new Error("Operational SQLite foreign key check failed")
  }
  const live = database
    .prepare(manifestSql)
    .all()
    .map(({ type, name, tbl_name, sql }) => [type, name, tbl_name, sql])
  if (JSON.stringify(live) !== JSON.stringify(currentSchema())) {
    throw new Error("Operational SQLite schema differs from the current declared schema")
  }
  const messages = database.prepare("SELECT count(*) AS n FROM session_messages").get().n
  const indexed = database.prepare("SELECT count(*) AS n FROM session_messages_fts_docsize").get().n
  const unmatched = database
    .prepare(
      `SELECT count(*) AS n FROM (
    SELECT message_rowid FROM session_messages EXCEPT SELECT id FROM session_messages_fts_docsize
    UNION ALL
    SELECT id FROM session_messages_fts_docsize EXCEPT SELECT message_rowid FROM session_messages
  )`
    )
    .get().n
  if (indexed !== messages || unmatched !== 0) {
    throw new Error("Transcript search index differs from session_messages; run search rebuild")
  }
  return { messages, indexed, schemaObjects: live.length }
}

const checkDerived = (database) => {
  const version = database.prepare("PRAGMA search.user_version").get()?.user_version
  if (version !== searchSchemaSection.version)
    throw new Error("Derived search schema version is not current")
  if (database.prepare("PRAGMA search.integrity_check").get()?.integrity_check !== "ok") {
    throw new Error("Derived search SQLite integrity check failed")
  }
  return { version }
}

const storageFileState = (paths) =>
  [
    paths.operational,
    `${paths.operational}-wal`,
    `${paths.operational}-shm`,
    paths.search,
    `${paths.search}-wal`,
    `${paths.search}-shm`
  ].map((filename) => {
    if (!existsSync(filename)) return [filename, null]
    const file = lstatSync(filename, { bigint: true })
    return [filename, [file.dev, file.ino, file.size, file.mtimeNs, file.ctimeNs].map(String)]
  })

const checkStorage = (dataRoot, confirmStopped) => {
  if (!confirmStopped) throw new Error("storage check requires --confirm-stopped")
  const paths = pathsFor(dataRoot)
  assertNoWalBytes([paths.operational, paths.search])
  assertNoOpenHandles(paths)
  const before = storageFileState(paths)
  const operational = openImmutable(paths.operational)
  let result
  try {
    const transcript = checkOperational(operational)
    if (existsSync(paths.search))
      operational.prepare("ATTACH DATABASE ? AS search").run(immutableUri(paths.search))
    result = {
      status: "ok",
      operational: transcript,
      search: existsSync(paths.search) ? checkDerived(operational) : null
    }
  } finally {
    operational.close()
  }
  assertNoOpenHandles(paths)
  assertNoWalBytes([paths.operational, paths.search])
  if (JSON.stringify(before) !== JSON.stringify(storageFileState(paths))) {
    throw new Error("Storage files changed during read-only check")
  }
  return result
}

const assertNoOpenHandles = (paths) => {
  const lsof = ["/usr/sbin/lsof", "/usr/bin/lsof"].find((candidate) => existsSync(candidate))
  if (lsof === undefined) throw new Error("Writer quiescence enforcement requires lsof")
  for (const filename of [
    paths.operational,
    `${paths.operational}-wal`,
    `${paths.operational}-shm`,
    paths.search,
    `${paths.search}-wal`,
    `${paths.search}-shm`
  ]) {
    if (!existsSync(filename)) continue
    const result = spawnSync(lsof, ["-F", "p", filename], { encoding: "utf8" })
    if (
      result.error ||
      result.status === null ||
      (result.status !== 0 && result.status !== 1) ||
      result.stderr
    ) {
      throw new Error("Could not prove storage writer quiescence with lsof")
    }
    if (result.status === 0 && result.stdout.trim()) {
      throw new Error(
        "Storage file remains open; stop Arden and other SQLite clients before maintenance"
      )
    }
  }
}

const rebuildSearch = (dataRoot, confirmStopped) => {
  if (!confirmStopped) throw new Error("search rebuild requires --confirm-stopped")
  const paths = pathsFor(dataRoot)
  assertNoWalBytes([paths.operational])
  assertNoOpenHandles(paths)
  const operational = new DatabaseSync(paths.operational)
  try {
    operational.exec("BEGIN IMMEDIATE")
    try {
      operational.exec("INSERT INTO session_messages_fts(session_messages_fts) VALUES ('rebuild')")
      operational.exec("COMMIT")
    } catch (error) {
      operational.exec("ROLLBACK")
      throw error
    }
    operational.exec("PRAGMA wal_checkpoint(TRUNCATE)")
  } finally {
    operational.close()
  }
  return checkStorage(dataRoot, true)
}

const parse = (args) => {
  const command = args.slice(0, 2).join(" ")
  if (command !== "storage check" && command !== "search rebuild") throw new Error(usage)
  let dataRoot
  let confirmStopped = false
  for (let index = 2; index < args.length; index += 1) {
    if (args[index] === "--data-root" && args[index + 1]) {
      dataRoot = args[++index]
    } else if (args[index] === "--confirm-stopped") {
      confirmStopped = true
    } else {
      throw new Error(usage)
    }
  }
  if (!dataRoot || !confirmStopped) throw new Error(usage)
  return { command, dataRoot, confirmStopped }
}

try {
  const args = parse(process.argv.slice(2))
  const result =
    args.command === "storage check"
      ? checkStorage(args.dataRoot, args.confirmStopped)
      : rebuildSearch(args.dataRoot, args.confirmStopped)
  process.stdout.write(`${JSON.stringify(result)}\n`)
} catch (error) {
  process.stderr.write(`storage maintenance: ${errorMessage(error)}\n`)
  process.exitCode = 1
}
