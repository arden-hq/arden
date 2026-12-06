import type { DatabaseSync } from "node:sqlite"
import type { Migration } from "./index.js"

const up = (database: DatabaseSync): void => {
  database.exec(`CREATE TABLE wiki_page_reads (
    page_id TEXT PRIMARY KEY,
    read_count INTEGER NOT NULL DEFAULT 0 CHECK(read_count >= 0),
    last_read_at TEXT NOT NULL
  )`)
}

export const wikiPageReads: Migration = {
  version: 224,
  name: "wiki_page_reads",
  foreignKeys: { kind: "enforced" },
  up
}
