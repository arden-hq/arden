import { ROLE } from "@arden-hq/std/message-vocabulary"
import type { Migration } from "./index.js"

const ALLOWED_ROLES = `'${ROLE.system}', '${ROLE.developer}', '${ROLE.user}', '${ROLE.interaction}', '${ROLE.assistant}', '${ROLE.handoff}', '${ROLE.tool}'`

export const handoffRole: Migration = {
  version: 217,
  name: "handoff_role",
  foreignKeys: { kind: "enforced" },
  up: (database) => {
    database.exec(`DROP TRIGGER session_messages_role_insert`)
    database.exec(`DROP TRIGGER session_messages_role_update`)
    database.exec(`CREATE TRIGGER session_messages_role_insert
      BEFORE INSERT ON session_messages
      WHEN NEW.role NOT IN (${ALLOWED_ROLES})
      BEGIN
        SELECT RAISE(ABORT, 'Unknown transcript message role');
      END`)
    database.exec(`CREATE TRIGGER session_messages_role_update
      BEFORE UPDATE OF role ON session_messages
      WHEN NEW.role NOT IN (${ALLOWED_ROLES})
      BEGIN
        SELECT RAISE(ABORT, 'Unknown transcript message role');
      END`)
    database.exec(`UPDATE session_messages
      SET role = '${ROLE.handoff}',
          message_json = json_set(message_json, '$.role', '${ROLE.handoff}'),
          search_text = NULL
      WHERE message_rowid IN (
        SELECT m.message_rowid
        FROM chat_compactions AS c
        JOIN session_messages AS m
          ON m.session_id = c.session_id AND m.message_id = c.compaction_id
        WHERE m.role = '${ROLE.assistant}'
          AND json_valid(m.message_json)
          AND json_extract(m.message_json, '$.compaction.kind') = 'session_handoff'
      )`)
    database.exec(`UPDATE sessions
      SET visible_message_count = (
        SELECT COUNT(*) FROM session_messages AS m
        WHERE m.session_id = sessions.session_id
          AND (m.seq >= sessions.context_from_seq OR m.seq = sessions.context_head_seq)
          AND NOT EXISTS (
            SELECT 1 FROM session_context_hidden AS h
            WHERE h.session_id = m.session_id AND h.seq = m.seq
          )
          AND m.role NOT IN ('${ROLE.system}', '${ROLE.developer}', '${ROLE.handoff}')
          AND json_type(m.message_json, '$.forked_from') IS NOT 'text'
      )
      WHERE session_id IN (SELECT DISTINCT session_id FROM chat_compactions)`)
  }
}
