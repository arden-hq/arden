import type { Migration } from "./index.js"

export const MESSAGE_REACTIONS_TABLE = `CREATE TABLE message_reactions (
      session_id TEXT NOT NULL REFERENCES sessions(session_id) ON DELETE CASCADE,
      message_id TEXT NOT NULL CHECK(length(message_id) > 0),
      actor TEXT NOT NULL CHECK(actor IN ('user', 'assistant')),
      emoji TEXT NOT NULL CHECK(length(emoji) > 0 AND length(CAST(emoji AS BLOB)) <= 64),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      wake_due_at TEXT,
      wake_key TEXT CHECK(wake_key IS NULL OR length(wake_key) > 0),
      PRIMARY KEY (session_id, message_id, actor),
      CHECK((wake_due_at IS NULL) = (wake_key IS NULL)),
      CHECK(wake_due_at IS NULL OR actor = 'user')
    ) WITHOUT ROWID`

export const MESSAGE_REACTIONS_WAKE_INDEX = `CREATE INDEX idx_message_reactions_wake_due
      ON message_reactions(wake_due_at) WHERE wake_due_at IS NOT NULL`

export const MESSAGE_REACTIONS_REMOVAL_TRIGGER = `CREATE TRIGGER message_reactions_cut_at_removal
      AFTER DELETE ON session_messages
      WHEN EXISTS (SELECT 1 FROM message_reactions WHERE session_id = OLD.session_id)
      BEGIN
        DELETE FROM message_reactions
        WHERE session_id = OLD.session_id AND message_id = OLD.message_id;
      END`

export const messageReactions: Migration = {
  version: 234,
  name: "message_reactions",
  foreignKeys: { kind: "enforced" },
  up: (database) => {
    database.exec(MESSAGE_REACTIONS_TABLE)
    database.exec(MESSAGE_REACTIONS_WAKE_INDEX)
    database.exec(MESSAGE_REACTIONS_REMOVAL_TRIGGER)
  }
}
