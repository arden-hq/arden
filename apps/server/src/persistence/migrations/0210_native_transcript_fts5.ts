import type { Migration } from "./index.js"

const FROZEN_NATIVE_TRANSCRIPT_FTS_STATEMENTS = [
  `CREATE VIRTUAL TABLE session_messages_fts USING fts5(
      search_text,
      content='session_messages',
      content_rowid='message_rowid',
      tokenize='unicode61 remove_diacritics 2'
    )`,
  `CREATE TRIGGER session_messages_fts_ai
      AFTER INSERT ON session_messages BEGIN
        INSERT INTO session_messages_fts(rowid, search_text) VALUES (NEW.message_rowid, NEW.search_text);
      END`,
  `CREATE TRIGGER session_messages_fts_ad
      AFTER DELETE ON session_messages BEGIN
        INSERT INTO session_messages_fts(session_messages_fts, rowid, search_text)
        VALUES ('delete', OLD.message_rowid, OLD.search_text);
      END`,
  `CREATE TRIGGER session_messages_fts_au
      AFTER UPDATE OF search_text ON session_messages BEGIN
        INSERT INTO session_messages_fts(session_messages_fts, rowid, search_text)
        VALUES ('delete', OLD.message_rowid, OLD.search_text);
        INSERT INTO session_messages_fts(rowid, search_text) VALUES (NEW.message_rowid, NEW.search_text);
      END`
]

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
    for (const statement of FROZEN_NATIVE_TRANSCRIPT_FTS_STATEMENTS) database.exec(statement)
    database.exec("INSERT INTO session_messages_fts(session_messages_fts) VALUES ('rebuild')")
  }
}
