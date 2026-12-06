import type { OperationalSchemaSection } from "../section.js"

const NATIVE_TRANSCRIPT_FTS_STATEMENTS = [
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
      END`,
  `CREATE TABLE wiki_page_reads (
    page_id TEXT PRIMARY KEY,
    read_count INTEGER NOT NULL DEFAULT 0 CHECK(read_count >= 0),
    last_read_at TEXT NOT NULL
  )`
] as const

export const contextSearchSyncSchemaSection = {
  name: "context.search-sync",
  storageDomain: "search_sync",
  tables: [
    "session_messages_fts",
    "session_messages_fts_config",
    "session_messages_fts_data",
    "session_messages_fts_docsize",
    "session_messages_fts_idx",
    "wiki_page_reads"
  ],
  indexes: [],
  triggers: ["session_messages_fts_ai", "session_messages_fts_ad", "session_messages_fts_au"],
  statements: NATIVE_TRANSCRIPT_FTS_STATEMENTS
} as const satisfies OperationalSchemaSection
