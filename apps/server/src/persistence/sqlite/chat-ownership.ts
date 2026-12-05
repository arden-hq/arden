import { Statement } from "effect/unstable/sql"

export const userChatSql = (alias?: string): Statement.Fragment => {
  const prefix = alias === undefined ? "" : `${alias}.`
  return Statement.fragment([
    Statement.literal(`${prefix}session_type = 'chat' AND ${prefix}origin_automation_id IS NULL`)
  ])
}
