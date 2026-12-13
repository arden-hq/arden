import type { Migration } from "./index.js"

export const PERMISSION_RULE_ORIGINS = `CREATE UNIQUE INDEX idx_permission_rules_identity ON permission_rules(
      list_kind, COALESCE(space_id, ''), COALESCE(automation_id, ''), subject_kind,
      COALESCE(tool_name, ''), COALESCE(server_name, ''), COALESCE(executable_path, ''),
      COALESCE(argument_prefix_json, ''), COALESCE(words, ''), COALESCE(origin, ''),
      COALESCE(path, ''), COALESCE(access, ''), COALESCE(key_id, ''),
      COALESCE(from_rule_id, ''))`

export const permissionRuleOrigins: Migration = {
  version: 235,
  name: "permission_rule_origins",
  foreignKeys: { kind: "enforced" },
  up: (database) => {
    database.exec("DROP INDEX idx_permission_rules_identity")
    database.exec(PERMISSION_RULE_ORIGINS)
  }
}
