import type { Migration } from "./index.js"

const SAME_IDENTITY = `
  b.list_kind = permission_rules.list_kind
  AND COALESCE(b.space_id, '') = COALESCE(permission_rules.space_id, '')
  AND COALESCE(b.automation_id, '') = COALESCE(permission_rules.automation_id, '')
  AND b.subject_kind = permission_rules.subject_kind
  AND COALESCE(b.tool_name, '') = COALESCE(permission_rules.tool_name, '')
  AND COALESCE(b.server_name, '') = COALESCE(permission_rules.server_name, '')
  AND COALESCE(b.executable_path, '') = COALESCE(permission_rules.executable_path, '')
  AND COALESCE(b.argument_prefix_json, '') = COALESCE(permission_rules.argument_prefix_json, '')
  AND COALESCE(b.words, '') = COALESCE(permission_rules.words, '')
  AND COALESCE(b.origin, '') = COALESCE(permission_rules.origin, '')
  AND COALESCE(b.path, '') = COALESCE(permission_rules.path, '')
  AND COALESCE(b.access, '') = COALESCE(permission_rules.access, '')
  AND COALESCE(b.key_id, '') = COALESCE(permission_rules.key_id, '')`

const RANK = (col: string) => `CASE ${col} WHEN 'never' THEN 2 WHEN 'ask' THEN 1 ELSE 0 END`

export const detachCompiledRules: Migration = {
  version: 240,
  name: "detach_compiled_rules",
  foreignKeys: { kind: "enforced" },
  up: (database) => {
    database.exec(`UPDATE run_questions
      SET closed_at = COALESCE(closed_at, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      WHERE closed_at IS NULL
        AND permission_offer_json IS NOT NULL
        AND json_extract(permission_offer_json, '$.change.kind') = 'rule'
        AND json_extract(permission_offer_json, '$.change.ruleId') IN (
          SELECT DISTINCT from_rule_id FROM permission_rules WHERE from_rule_id IS NOT NULL
        )`)
    database.exec(`DELETE FROM permission_rules
      WHERE EXISTS (
        SELECT 1 FROM permission_rules AS b
        WHERE b.rule_id != permission_rules.rule_id
          AND ${SAME_IDENTITY}
          AND (
            ${RANK("b.decision")} > ${RANK("permission_rules.decision")}
            OR (
              ${RANK("b.decision")} = ${RANK("permission_rules.decision")}
              AND (
                (b.from_rule_id IS NULL AND permission_rules.from_rule_id IS NOT NULL)
                OR ((b.from_rule_id IS NULL) = (permission_rules.from_rule_id IS NULL) AND b.rule_id < permission_rules.rule_id)
              )
            )
          )
      )`)
    database.exec(`UPDATE permission_rules SET from_rule_id = NULL WHERE from_rule_id IS NOT NULL`)
  }
}
