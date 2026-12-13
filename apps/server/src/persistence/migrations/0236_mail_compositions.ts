import type { Migration } from "./index.js"

export const MAIL_COMPOSITIONS_TABLE = `CREATE TABLE mail_compositions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ref TEXT NOT NULL UNIQUE,
  run_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  tool_call_id TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1 CHECK(revision > 0),
  state TEXT NOT NULL DEFAULT 'draft' CHECK(state IN ('draft', 'saving', 'sending', 'uncertain', 'sent', 'discarded')),
  content_json TEXT NOT NULL CHECK(json_valid(content_json)),
  reply_json TEXT CHECK(reply_json IS NULL OR json_valid(reply_json)),
  gmail_json TEXT CHECK(gmail_json IS NULL OR json_valid(gmail_json)),
  saved_revision INTEGER,
  dispatch_id TEXT,
  dispatch_tool TEXT CHECK(dispatch_tool IN ('email_draft', 'email_send','email_reply')),
  problem TEXT,
  updated_at TEXT NOT NULL,
  UNIQUE(run_id, tool_call_id),
  FOREIGN KEY (run_id, session_id, tool_call_id)
    REFERENCES tool_calls(run_id, session_id, tool_call_id) ON DELETE CASCADE,
  CHECK((dispatch_id IS NULL) = (dispatch_tool IS NULL)),
  CHECK((state IN ('saving', 'sending', 'uncertain')) = (dispatch_id IS NOT NULL)),
  CHECK((gmail_json IS NULL) = (saved_revision IS NULL))
)`

export const MAIL_COMPOSITION_VIEWERS = `CREATE TABLE mail_composition_viewers (
  viewer_session_id TEXT NOT NULL REFERENCES sessions(session_id) ON DELETE CASCADE,
  composition_id INTEGER NOT NULL REFERENCES mail_compositions(id) ON DELETE CASCADE,
  PRIMARY KEY(viewer_session_id, composition_id)
)`

export const MAIL_COMPOSITIONS_SOURCE = `CREATE INDEX idx_mail_compositions_source
  ON mail_composition_viewers(composition_id)`

export const MAIL_COMPOSITIONS_INTERRUPTED = `CREATE INDEX idx_mail_compositions_interrupted
  ON mail_compositions(state) WHERE state IN ('sending','saving')`

export const mailCompositions: Migration = {
  version: 236,
  name: "mail_compositions",
  foreignKeys: { kind: "enforced" },
  up: (database) => {
    database.exec(MAIL_COMPOSITIONS_TABLE)
    database.exec(MAIL_COMPOSITION_VIEWERS)
    database.exec(MAIL_COMPOSITIONS_SOURCE)
    database.exec(MAIL_COMPOSITIONS_INTERRUPTED)
  }
}
