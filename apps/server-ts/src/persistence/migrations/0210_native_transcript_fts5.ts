import { NATIVE_TRANSCRIPT_FTS_STATEMENTS } from "../schema/sections/context-search-sync.js"
import type { Migration } from "./index.js"

export const nativeTranscriptFts5: Migration = {
  version: 210,
  name: "native_transcript_fts5",
  foreignKeys: { kind: "enforced" },
  up: (database) => {
    database.exec("DROP TRIGGER IF EXISTS session_messages_search_ai")
    database.exec("DROP TRIGGER IF EXISTS session_messages_search_ad")
    database.exec("DROP TRIGGER IF EXISTS session_messages_search_au")
    database.exec("DROP TABLE IF EXISTS transcript_search_changes")
    database.exec("DROP TABLE IF EXISTS transcript_search_clock")
    database.exec("DROP TABLE IF EXISTS transcript_search_source")
    for (const statement of NATIVE_TRANSCRIPT_FTS_STATEMENTS) database.exec(statement)
    database.exec("INSERT INTO session_messages_fts(session_messages_fts) VALUES ('rebuild')")
  }
}
